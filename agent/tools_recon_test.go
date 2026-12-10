package agent

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
	actool "github.com/Autumn-27/norma/tool"
)

func reconToolTestDB(t *testing.T) *db.DB {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "recon-tool.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func callReconTool(t *testing.T, ts *ToolSet, payload any) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(payload)
	tool := ts.getReconResults()
	res, err := tool.Call(context.Background(), raw, nil)
	if err != nil {
		t.Fatalf("get_recon_results Call error: %v", err)
	}
	text := res.Flatten()
	var out map[string]any
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		// Errorf 文本非 JSON → 包一层，统一断言入口。
		out = map[string]any{"error": text}
	}
	return out
}

func TestGetReconResultsQueries(t *testing.T) {
	d := reconToolTestDB(t)
	rs := d.Recon()
	seed := []*db.ReconRecord{
		{JobID: "j1", ToolID: "pentest.scan.dir-enum", Target: "http://a.example.com", Summary: map[string]any{"total": 3.0}, JobCreatedAt: "2026-12-02T10:00:00Z"},
		{JobID: "j2", ToolID: "pentest.scan.port-scan", Target: "http://a.example.com", Summary: map[string]any{"ports": []any{}}, JobCreatedAt: "2026-12-02T11:00:00Z"},
		{JobID: "j3", ToolID: "web.http_headers", Target: "http://b.example.com", Summary: map[string]any{"status_code": 200.0}, JobCreatedAt: "2026-12-02T12:00:00Z"},
	}
	for _, r := range seed {
		if err := rs.Upsert(r); err != nil {
			t.Fatal(err)
		}
	}

	ts := NewToolSet(nil, "worker")
	ts.SetAssetStore(d.Assets(), d.Assets().Companies())

	// 全量（默认 limit）。
	out := callReconTool(t, ts, map[string]any{})
	if out["count"] != 3.0 {
		t.Fatalf("count=%v, want 3", out["count"])
	}
	recs := out["records"].([]any)
	first := recs[0].(map[string]any)
	if first["job_id"] != "j3" {
		t.Fatalf("新到旧排序失败: %v", first["job_id"])
	}
	if first["summary"].(map[string]any)["status_code"] != 200.0 {
		t.Fatalf("summary 透传失败: %v", first["summary"])
	}

	// target 过滤。
	out = callReconTool(t, ts, map[string]any{"target": "http://a.example.com"})
	if out["count"] != 2.0 {
		t.Fatalf("target 过滤 count=%v, want 2", out["count"])
	}

	// tool_id 过滤。
	out = callReconTool(t, ts, map[string]any{"tool_id": "web.http_headers"})
	if out["count"] != 1.0 {
		t.Fatalf("tool_id 过滤 count=%v, want 1", out["count"])
	}

	// limit。
	out = callReconTool(t, ts, map[string]any{"limit": 1})
	if out["count"] != 1.0 {
		t.Fatalf("limit 失效: %v", out["count"])
	}

	// 红线:stdout_tail 含原始响应头(Cookie 等凭据),不得进入返回值。
	if err := rs.Upsert(&db.ReconRecord{
		JobID: "j4", ToolID: "web.http_headers", Target: "http://c.example.com",
		Summary:      map[string]any{"status_code": 200.0},
		StdoutTail:   "Set-Cookie: session=secret123\r\nServer: nginx",
		JobCreatedAt: "2026-12-02T13:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	out = callReconTool(t, ts, map[string]any{"target": "http://c.example.com"})
	recs, ok := out["records"].([]any)
	if !ok {
		t.Fatalf("records 缺失: %+v", out)
	}
	if len(recs) != 1 {
		t.Fatalf("target 过滤 want 1, got %d", len(recs))
	}
	row := recs[0].(map[string]any)
	if _, has := row["stdout_tail"]; has {
		t.Fatalf("stdout_tail 含原始凭据,不得返回: %+v", row)
	}
	if _, has := row["summary"]; !has {
		t.Fatalf("summary 应保留: %+v", row)
	}
}

func TestGetReconResultsUnavailableWithoutStore(t *testing.T) {
	ts := NewToolSet(nil, "worker")
	out := callReconTool(t, ts, map[string]any{})
	// insertAssets 同款守卫：返回 Errorf 文本而非 panic。
	text, _ := out["error"].(string)
	if !strings.Contains(text, "未启用") {
		t.Fatalf("缺 store 应返回未启用文案: %+v", out)
	}
}

func TestGetReconResultsRegisteredInAllToolLists(t *testing.T) {
	d := reconToolTestDB(t)
	ts := NewToolSet(nil, "worker")
	ts.SetAssetStore(d.Assets(), d.Assets().Companies())
	for _, listName := range []string{"planner", "worker", "main"} {
		var tools []actool.CoreTool
		switch listName {
		case "planner":
			tools = ts.PlannerTools()
		case "worker":
			tools = ts.WorkerTools()
		case "main":
			tools = ts.MainAgentTools()
		}
		found := false
		for _, tool := range tools {
			if tool.Name() == "get_recon_results" {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("%s 工具列表缺少 get_recon_results", listName)
		}
	}
}
