package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// TCP 探活没有 HTTP 语义，但必须经转发器 CONNECT 出网，不能从本机直连。
// 192.0.2.1 是 TEST-NET，假上游只回 200，证明请求确实到了代理而不是去拨号目标。
func TestDialProbeUsesForwarderForExternalTarget(t *testing.T) {
	oldAddr, _ := egressForwardAddr.Load().(string)
	t.Cleanup(func() { egressForwardAddr.Store(oldAddr) })

	var connects int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "connect required", http.StatusMethodNotAllowed)
			return
		}
		atomic.AddInt32(&connects, 1)
		h, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "no hijack", http.StatusInternalServerError)
			return
		}
		c, rw, err := h.Hijack()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n")
		_ = rw.Flush()
	}))
	defer upstream.Close()

	fp, err := newDynamicForwardProxy(func() string { return upstream.URL })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()
	egressForwardAddr.Store(fp.Addr())

	if err := dialProbe(context.Background(), "192.0.2.1:80", 2*time.Second); err != nil {
		t.Fatalf("dialProbe through forwarder: %v", err)
	}
	if got := atomic.LoadInt32(&connects); got != 1 {
		t.Fatalf("upstream CONNECT count = %d, want 1", got)
	}
}
