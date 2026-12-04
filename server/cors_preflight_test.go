package server

// CORS 预检允许列表必须含 PATCH(分级调整/资产标注的根因):预检
// Access-Control-Request-Method: PATCH 若被拒,浏览器直接 Failed to fetch,
// 请求永远到不了 handler。
import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCORSPreflightAllowsPATCH(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("postgres unavailable (%v) — skipping", err)
	}
	defer m.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &Server{ctx: ctx, m: m, engine: NewEngine(m)}

	req := httptest.NewRequest("OPTIONS", "/api/exploration/findings/453", nil)
	req.Header.Set("Origin", "http://127.0.0.1:5173")
	req.Header.Set("Access-Control-Request-Method", "PATCH")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, req)

	allow := w.Header().Get("Access-Control-Allow-Methods")
	if !strings.Contains(allow, "PATCH") {
		t.Fatalf("preflight Allow-Methods missing PATCH: %q (status %d)", allow, w.Code)
	}
}
