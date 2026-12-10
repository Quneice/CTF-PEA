package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

// reconFakeSidecar 返回固定 jobs 列表的假 sidecar（GET /api/jobs）。
func reconFakeSidecar(t *testing.T, jobs []map[string]any, status int) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"jobs": jobs})
	}))
}

func reconSyncTestServer(t *testing.T) (*Server, *db.ReconStore) {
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
	return &Server{m: m}, as.Recon()
}

func reconTestJobs() []map[string]any {
	bigStdout := strings.Repeat("x", 10*1024)
	return []map[string]any{
		{
			"id": "j1", "tool_id": "pentest.scan.dir-enum", "status": "success",
			"params":  map[string]any{"target_url": "http://127.0.0.1:18887/"},
			"data":    map[string]any{"rows": []any{map[string]any{"path": "admin", "status": 200.0}}, "total": 1.0},
			"stdout":  bigStdout,
			"created_at": "2026-12-02T10:00:00Z",
		},
		{
			"id": "j2", "tool_id": "web.http_headers", "status": "success",
			"params":  map[string]any{"url": "http://127.0.0.1:18887/"},
			"data":    map[string]any{"status_code": 200.0, "headers": map[string]any{"Server": "test"}},
			"stdout":  "",
			"created_at": "2026-12-02T10:05:00Z",
		},
		// 非白名单工具 → 跳过
		{
			"id": "j3", "tool_id": "web.sqlmap", "status": "success",
			"params": map[string]any{"url": "http://x/"}, "data": map[string]any{},
		},
		// 非 success → 跳过
		{
			"id": "j4", "tool_id": "pentest.scan.port-scan", "status": "error",
			"params": map[string]any{"target": "192.168.1.0/24"}, "data": map[string]any{},
		},
	}
}

func TestReconSyncOnce(t *testing.T) {
	s, rs := reconSyncTestServer(t)
	upstream := reconFakeSidecar(t, reconTestJobs(), http.StatusOK)
	defer upstream.Close()
	if err := s.SetPentestTools(upstream.URL, "admin-tok", "mcp-tok"); err != nil {
		t.Fatal(err)
	}

	if err := s.reconSyncOnce(); err != nil {
		t.Fatalf("reconSyncOnce: %v", err)
	}
	recs, err := rs.List("", "", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 2 {
		t.Fatalf("want 2 条入库(白名单+success), got %d: %+v", len(recs), recs)
	}
	// 新到旧：j2(10:05) → j1(10:00)。
	if recs[0].JobID != "j2" || recs[1].JobID != "j1" {
		t.Fatalf("排序不符: %s,%s", recs[0].JobID, recs[1].JobID)
	}
	if recs[1].Target != "http://127.0.0.1:18887" {
		t.Fatalf("j1 target 归一化失败: %q", recs[1].Target)
	}
	if len(recs[1].StdoutTail) != reconStdoutTail {
		t.Fatalf("stdout 尾部应截到 %d 字节, got %d", reconStdoutTail, len(recs[1].StdoutTail))
	}
	if recs[0].ToolID != "web.http_headers" {
		t.Fatalf("j2 tool_id 失真: %q", recs[0].ToolID)
	}

	// 再跑一次：job_id 去重，不重复入库。
	if err := s.reconSyncOnce(); err != nil {
		t.Fatalf("二次 reconSyncOnce: %v", err)
	}
	recs2, _ := rs.List("", "", 100)
	if len(recs2) != 2 {
		t.Fatalf("二次同步后 want 仍 2 条, got %d", len(recs2))
	}

	// 用户删除 j1（写墓碑）→ 下一拍同步不得复活。
	if err := rs.Delete("j1"); err != nil {
		t.Fatal(err)
	}
	if err := s.reconSyncOnce(); err != nil {
		t.Fatalf("删除后 reconSyncOnce: %v", err)
	}
	recs3, _ := rs.List("", "", 100)
	if len(recs3) != 1 || recs3[0].JobID != "j2" {
		t.Fatalf("墓碑未生效, j1 复活: %+v", recs3)
	}
}

func TestReconSyncAutoIngestsAssets(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	jobs := []map[string]any{
		{
			"id": "p1", "tool_id": "pentest.scan.port-scan", "status": "success",
			"params": map[string]any{"target": "10.99.88.77"},
			"data": map[string]any{"total": 2.0, "ports": []any{
				map[string]any{"target": "10.99.88.77", "port": 22.0, "line": "[*] 10.99.88.77:22 ssh [Product:OpenSSH]"},
				map[string]any{"target": "10.99.88.77", "port": 8080.0, "line": "[*] http://10.99.88.77:8080 http [Product:nginx]"},
			}},
			"created_at": "2026-12-10T08:00:00Z",
		},
		{
			"id": "d1", "tool_id": "pentest.scan.dir-enum", "status": "success",
			"params": map[string]any{"target_url": "http://10.99.88.77:8080"},
			"data": map[string]any{"total": 1.0, "rows": []any{
				map[string]any{"path": "/admin", "status": 200.0},
			}},
			"created_at": "2026-12-10T08:01:00Z",
		},
		{
			"id": "s1", "tool_id": "pentest.scan.subdomain-enum", "status": "success",
			"params": map[string]any{"target": "example.test"},
			"data": map[string]any{"total_rows": 1.0, "rows": []any{
				map[string]any{"subdomain": "api.example.test", "ip": "10.99.88.77", "alive": true, "title": "API"},
			}},
			"created_at": "2026-12-10T08:02:00Z",
		},
	}
	upstream := reconFakeSidecar(t, jobs, http.StatusOK)
	defer upstream.Close()
	if err := s.SetPentestTools(upstream.URL, "admin-tok", "mcp-tok"); err != nil {
		t.Fatal(err)
	}
	if err := s.reconSyncOnce(); err != nil {
		t.Fatalf("reconSyncOnce: %v", err)
	}

	var openPorts string
	var ipID int64
	if err := s.m.pg.QueryRow(`SELECT id, COALESCE(open_ports,'[]') FROM assets WHERE type='ip' AND ip='10.99.88.77'`).
		Scan(&ipID, &openPorts); err != nil {
		t.Fatalf("port-scan did not create the IP asset: %v", err)
	}
	if !strings.Contains(openPorts, `"port":22`) || !strings.Contains(openPorts, `"port":8080`) {
		t.Fatalf("IP open_ports = %s, want ports 22 and 8080", openPorts)
	}

	var n int
	if err := s.m.pg.QueryRow(`SELECT count(*) FROM assets WHERE type='service' AND url='http://10.99.88.77:8080'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("HTTP service count = %d err=%v, want 1", n, err)
	}
	if err := s.m.pg.QueryRow(`SELECT count(*) FROM assets WHERE type='service' AND service_name='ssh' AND port=22`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("SSH service count = %d err=%v, want 1", n, err)
	}
	if err := s.m.pg.QueryRow(`SELECT count(*) FROM assets WHERE type='endpoint' AND url='http://10.99.88.77:8080/admin'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("dir-enum endpoint count = %d err=%v, want 1", n, err)
	}
	if err := s.m.pg.QueryRow(`SELECT count(*) FROM assets WHERE type='subdomain' AND domain='api.example.test'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("subdomain count = %d err=%v, want 1", n, err)
	}
	// 私网目标自动归一为内网,资产页内网筛选/拓扑能看到。
	for _, q := range []string{
		`SELECT count(*) FROM assets WHERE type='ip' AND ip='10.99.88.77' AND network_position='internal'`,
		`SELECT count(*) FROM assets WHERE type='service' AND url='http://10.99.88.77:8080' AND network_position='internal'`,
		`SELECT count(*) FROM assets WHERE type='endpoint' AND url='http://10.99.88.77:8080/admin' AND network_position='internal'`,
	} {
		if err := s.m.pg.QueryRow(q).Scan(&n); err != nil || n != 1 {
			t.Fatalf("internal position query failed: n=%d err=%v q=%s", n, err, q)
		}
	}
}

func TestReconSyncOnceServerError(t *testing.T) {
	s, rs := reconSyncTestServer(t)
	upstream := reconFakeSidecar(t, nil, http.StatusInternalServerError)
	defer upstream.Close()
	if err := s.SetPentestTools(upstream.URL, "admin-tok", "mcp-tok"); err != nil {
		t.Fatal(err)
	}
	if err := s.reconSyncOnce(); err == nil {
		t.Fatal("sidecar 500 应返回错误供循环记录")
	}
	recs, _ := rs.List("", "", 100)
	if len(recs) != 0 {
		t.Fatalf("失败同步不得入库, got %d", len(recs))
	}
}

func TestReconSyncNilGuards(t *testing.T) {
	// 无 sidecar：Once 与 StartReconSync 都应安全 no-op。
	s, _ := reconSyncTestServer(t)
	if err := s.reconSyncOnce(); err != nil {
		t.Fatalf("nil sidecar Once 应 no-op, got %v", err)
	}
	s.StartReconSync() // 不起循环、不 panic
	// 无 Manager：同样 no-op。
	s2 := &Server{}
	if err := s2.SetPentestTools("http://127.0.0.1:1", "a", "b"); err != nil {
		t.Fatal(err)
	}
	if err := s2.reconSyncOnce(); err != nil {
		t.Fatalf("nil manager Once 应 no-op, got %v", err)
	}
}

func TestReconSyncLoopStartsAndStops(t *testing.T) {
	s, rs := reconSyncTestServer(t)
	upstream := reconFakeSidecar(t, reconTestJobs(), http.StatusOK)
	defer upstream.Close()
	if err := s.SetPentestTools(upstream.URL, "admin-tok", "mcp-tok"); err != nil {
		t.Fatal(err)
	}
	// 缩短间隔让循环在测试窗口内真正走到一拍。
	orig := reconSyncInterval
	reconSyncInterval = 25 * time.Millisecond
	defer func() { reconSyncInterval = orig }()

	ctx, cancel := context.WithCancel(context.Background())
	s.ctx = ctx
	s.StartReconSync()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if n, _ := rs.List("", "", 1); len(n) > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	recs, _ := rs.List("", "", 10)
	if len(recs) != 2 {
		t.Fatalf("循环一拍后 want 2 条入库, got %d", len(recs))
	}
	cancel() // ctx 取消 → 循环退出（不验证 goroutine 泄漏,只验证不 panic）
}
