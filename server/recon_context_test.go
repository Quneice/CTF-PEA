package server

import (
	"fmt"
	"strconv"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func reconContextFixture(t *testing.T) (*Server, *db.AssetStore, int64) {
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
		{
			JobID: "r1", ToolID: "pentest.scan.web-fingerprint", Target: "http://app.example.com",
			RootDomain: "example.com",
			Summary: map[string]any{
				"detected_cms": []any{map[string]any{"cms_id": "wordpress", "name": "WordPress", "confidence": 0.9, "source": "builtin"}},
			},
			JobCreatedAt: "2026-12-02T10:00:00Z",
		},
		{
			JobID: "r2", ToolID: "pentest.scan.port-scan", Target: "192.168.1.10",
			Summary:      map[string]any{"ports": []any{map[string]any{"target": "192.168.1.10", "port": 80.0, "line": "open"}}},
			JobCreatedAt: "2026-12-02T10:10:00Z",
		},
		{
			// scope 之外的同形网段：应被过滤（诱饵 2）。
			JobID: "r3", ToolID: "pentest.scan.port-scan", Target: "10.0.0.0/24",
			Summary:      map[string]any{"ports": []any{map[string]any{"target": "10.0.0.5", "port": 22.0}}},
			JobCreatedAt: "2026-12-02T10:20:00Z",
		},
		{
			// 后缀边界诱饵：notexample.com 不得命中 example.com scope。
			JobID: "r4", ToolID: "pentest.scan.dir-enum", Target: "http://notexample.com",
			Summary:      map[string]any{"rows": []any{map[string]any{"path": "admin", "status": 200.0}}},
			JobCreatedAt: "2026-12-02T10:30:00Z",
		},
		{
			// 超过 7 天的旧记录：无 scope 回退时不应出现。
			JobID: "r5", ToolID: "pentest.scan.port-scan", Target: "old.example.com",
			Summary:      map[string]any{"ports": []any{map[string]any{"target": "old.example.com", "port": 8080.0}}},
			JobCreatedAt: "2026-11-01T10:00:00Z",
		},
	}
	for _, r := range seed {
		if err := rs.Upsert(r); err != nil {
			t.Fatal(err)
		}
	}
	task, err := m.CreateTask("recon ctx", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	taskID, _ := strconv.ParseInt(task.ID, 10, 64)
	return &Server{m: m}, as, taskID
}

func TestReconContextBlockScoped(t *testing.T) {
	s, as, taskID := reconContextFixture(t)
	if _, err := as.AddAgentScope(taskID, "root_domain", "example.com", "测试", "manual"); err != nil {
		t.Fatal(err)
	}
	if _, err := as.AddAgentScope(taskID, "ip", "192.168.1.10", "测试", "manual"); err != nil {
		t.Fatal(err)
	}
	checker := as.ScopeChecker(taskID)
	if !checker.Enforce() {
		t.Fatal("scope 已登记, Enforce 应为 true")
	}
	block := s.reconContextBlock(checker.Check)

	if !strings.Contains(block, "<recon-context>") || !strings.Contains(block, "</recon-context>") {
		t.Fatalf("缺标签: %q", block)
	}
	if !strings.Contains(block, "app.example.com") || !strings.Contains(block, "WordPress") {
		t.Fatalf("指纹记录未注入: %q", block)
	}
	if !strings.Contains(block, "192.168.1.10:80") {
		t.Fatalf("端口记录未注入: %q", block)
	}
	if strings.Contains(block, "10.0.0.0/24") || strings.Contains(block, "10.0.0.5") {
		t.Fatalf("scope 外网段记录泄漏: %q", block)
	}
	if strings.Contains(block, "notexample.com") {
		t.Fatalf("后缀边界诱饵泄漏: %q", block)
	}
	if strings.Contains(block, "get_recon_results") == false {
		t.Fatalf("缺完整历史查询提示: %q", block)
	}
}

func TestReconContextBlockUnscopedFallback(t *testing.T) {
	s, as, taskID := reconContextFixture(t)
	checker := as.ScopeChecker(taskID)
	if checker.Enforce() {
		t.Fatal("未登记 scope, Enforce 应为 false")
	}
	// agent 包装层对 Enforce=false 传 nil check → 服务端走近期回退。
	block := s.reconContextBlock(nil)
	// 回退取近期记录：不按 scope 过滤，但 7 天外的旧记录排除。
	if !strings.Contains(block, "notexample.com") {
		t.Fatalf("回退应含近期记录: %q", block)
	}
	if strings.Contains(block, "old.example.com") {
		t.Fatalf("7 天外旧记录不应出现在回退中: %q", block)
	}
}

func TestReconContextBlockTruncates(t *testing.T) {
	useTempDSN(t)
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	as := m.Assets()
	if as == nil {
		t.Skip("asset store 未启用")
	}
	rs := as.Recon()
	ports := make([]any, 0, 500)
	for i := 0; i < 500; i++ {
		ports = append(ports, map[string]any{"target": "192.168.1.10", "port": float64(1000 + i%500)})
	}
	// 每条记录渲染 ~320 字节，16 条越过 4KB 上限触发截断。
	for i := 0; i < 16; i++ {
		if err := rs.Upsert(&db.ReconRecord{
			JobID: "big" + strconv.Itoa(i), ToolID: "pentest.scan.port-scan", Target: "192.168.1.10",
			Summary:      map[string]any{"ports": ports},
			JobCreatedAt: fmt.Sprintf("2026-12-02T11:%02d:00Z", i),
		}); err != nil {
			t.Fatal(err)
		}
	}
	s := &Server{m: m}
	block := s.reconContextBlock(nil) // 无 scope 回退
	if len(block) > 4096+256 {
		t.Fatalf("块超限: %d 字节", len(block))
	}
	if !strings.Contains(block, "已截断") {
		t.Fatalf("缺截断标记: %q", block)
	}
}

func TestReconContextBlockEmpty(t *testing.T) {
	useTempDSN(t)
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	s := &Server{m: m}
	if got := s.reconContextBlock(nil); got != "" {
		t.Fatalf("空库应返回空, got %q", got)
	}
}
