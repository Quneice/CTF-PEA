package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

// reconAPIFixture 建真实 store + 只挂 /api/recon/* 的 mux，返回请求器。
func reconAPIFixture(t *testing.T) (func(method, target string) *httptest.ResponseRecorder, *db.ReconStore) {
	t.Helper()
	useTempDSN(t)
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	as := m.Assets()
	if as == nil {
		t.Skip("asset store 未启用")
	}
	rs := as.Recon()
	seed := []*db.ReconRecord{
		{JobID: "j1", ToolID: "pentest.scan.dir-enum", Target: "http://a.example.com", RootDomain: "example.com", Summary: map[string]any{"total": 3.0}, JobCreatedAt: "2026-12-01T10:00:00Z"},
		{JobID: "j2", ToolID: "pentest.scan.port-scan", Target: "http://a.example.com", Summary: map[string]any{"ports": []any{}}, JobCreatedAt: "2026-12-02T10:00:00Z"},
		{JobID: "j3", ToolID: "web.http_headers", Target: "http://b.example.com", Summary: map[string]any{"status_code": 200.0}, JobCreatedAt: "2026-12-02T11:00:00Z"},
	}
	for _, r := range seed {
		if err := rs.Upsert(r); err != nil {
			t.Fatal(err)
		}
	}
	s := &Server{m: m}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/recon/targets", s.reconTargets)
	mux.HandleFunc("GET /api/recon/records", s.reconRecords)
	mux.HandleFunc("DELETE /api/recon/records/{job_id}", s.reconRecordDelete)
	call := func(method, target string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
		return rec
	}
	return call, rs
}

func decodeJSONBody(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", rec.Code, rec.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("bad json: %v", err)
	}
	return out
}

func TestReconTargetsAPI(t *testing.T) {
	call, _ := reconAPIFixture(t)
	out := decodeJSONBody(t, call("GET", "/api/recon/targets"))
	targets, _ := out["targets"].([]any)
	if len(targets) != 2 {
		t.Fatalf("want 2 targets, got %d: %+v", len(targets), out)
	}
	first := targets[0].(map[string]any)
	if first["target"] != "http://b.example.com" {
		t.Fatalf("最近使用在前失败: %+v", first)
	}
	second := targets[1].(map[string]any)
	if second["target"] != "http://a.example.com" || second["tools"] != 2.0 {
		t.Fatalf("tools 聚合失败: %+v", second)
	}
}

func TestReconRecordsAPIFilters(t *testing.T) {
	call, _ := reconAPIFixture(t)
	// 按 target 过滤。
	out := decodeJSONBody(t, call("GET", "/api/recon/records?target=http%3A%2F%2Fa.example.com"))
	recs, _ := out["records"].([]any)
	if len(recs) != 2 {
		t.Fatalf("target 过滤 want 2, got %d", len(recs))
	}
	// 按 tool_id 过滤。
	out = decodeJSONBody(t, call("GET", "/api/recon/records?tool_id=web.http_headers"))
	recs, _ = out["records"].([]any)
	if len(recs) != 1 || recs[0].(map[string]any)["job_id"] != "j3" {
		t.Fatalf("tool_id 过滤失败: %+v", recs)
	}
	// limit。
	out = decodeJSONBody(t, call("GET", "/api/recon/records?limit=1"))
	recs, _ = out["records"].([]any)
	if len(recs) != 1 {
		t.Fatalf("limit 失效: %d", len(recs))
	}
	// 不带参数 → 全量。
	out = decodeJSONBody(t, call("GET", "/api/recon/records"))
	recs, _ = out["records"].([]any)
	if len(recs) != 3 {
		t.Fatalf("全量 want 3, got %d", len(recs))
	}
}

func TestReconRecordDeleteAPI(t *testing.T) {
	call, rs := reconAPIFixture(t)
	rec := call("DELETE", "/api/recon/records/j1")
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status = %d", rec.Code)
	}
	if ok, _ := rs.HasJobID("j1"); ok {
		t.Fatal("j1 应已删除")
	}
	// 未知 job → 404。
	rec = call("DELETE", "/api/recon/records/missing")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing delete status = %d, want 404", rec.Code)
	}
}
