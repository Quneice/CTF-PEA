package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestEgressRouteFor(t *testing.T) {
	cases := []struct {
		capture bool
		global  string
		route   string
	}{
		{true, "http://proxy:8080", "capture_global"},
		{true, "", "capture_direct"},
		{false, "http://proxy:8080", "global"},
		{false, "", "direct"},
		{false, "  ", "direct"},
	}
	for _, tc := range cases {
		route, label := egressRouteFor(tc.capture, tc.global)
		if route != tc.route || label == "" {
			t.Errorf("egressRouteFor(%v,%q) = (%q,%q), want route %q",
				tc.capture, tc.global, route, label, tc.route)
		}
	}
}

func TestCurrentEgressCoalescesConcurrentProbes(t *testing.T) {
	old := probeCurrentEgressFn
	t.Cleanup(func() { probeCurrentEgressFn = old })

	var calls int32
	release := make(chan struct{})
	probeCurrentEgressFn = func(context.Context, string, string, []string, time.Duration) egressProbeResult {
		atomic.AddInt32(&calls, 1)
		<-release
		return egressProbeResult{OK: true, ExitIP: "1.2.3.4", Via: "http", LatencyMS: 7, Probes: []egressAttempt{}}
	}
	m := &Manager{}
	first := make(chan currentEgressReport, 1)
	go func() { first <- m.CurrentEgress(context.Background()) }()
	for atomic.LoadInt32(&calls) == 0 {
		time.Sleep(time.Millisecond)
	}
	second := make(chan currentEgressReport, 1)
	go func() { second <- m.CurrentEgress(context.Background()) }()
	time.Sleep(10 * time.Millisecond)
	close(release)

	for _, ch := range []chan currentEgressReport{first, second} {
		select {
		case rep := <-ch:
			if !rep.OK || rep.IP != "1.2.3.4" {
				t.Fatalf("report = %+v", rep)
			}
		case <-time.After(time.Second):
			t.Fatal("CurrentEgress did not return")
		}
	}
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("probe calls = %d, want 1 (coalesced)", got)
	}

	// TTL 内重复调用直接拿缓存。
	_ = m.CurrentEgress(context.Background())
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("cached call probed again: %d", got)
	}

	// 过期后重新探测。
	m.egressMu.Lock()
	m.egressCachedAt = time.Now().Add(-2 * currentEgressTTL)
	m.egressMu.Unlock()
	_ = m.CurrentEgress(context.Background())
	if got := atomic.LoadInt32(&calls); got != 2 {
		t.Fatalf("expired cache probe calls = %d, want 2", got)
	}
}

func TestGetCurrentEgressHandler(t *testing.T) {
	old := probeCurrentEgressFn
	t.Cleanup(func() { probeCurrentEgressFn = old })
	probeCurrentEgressFn = func(context.Context, string, string, []string, time.Duration) egressProbeResult {
		return egressProbeResult{OK: true, ExitIP: "5.6.7.8", Via: "http", LatencyMS: 12, Probes: []egressAttempt{}}
	}
	m := &Manager{globalProxy: "http://127.0.0.1:7897"}
	s := &Server{m: m}
	w := httptest.NewRecorder()
	s.getCurrentEgress(w, httptest.NewRequest(http.MethodGet, "/api/egress/ip", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", w.Code, w.Body.String())
	}
	var rep currentEgressReport
	if err := json.Unmarshal(w.Body.Bytes(), &rep); err != nil {
		t.Fatal(err)
	}
	if !rep.OK || rep.IP != "5.6.7.8" || rep.Route != "global" || rep.RouteLabel == "" {
		t.Fatalf("report = %+v", rep)
	}
}

func TestCurrentEgressReportsProbeFailure(t *testing.T) {
	old := probeCurrentEgressFn
	t.Cleanup(func() { probeCurrentEgressFn = old })
	probeCurrentEgressFn = func(context.Context, string, string, []string, time.Duration) egressProbeResult {
		return egressProbeResult{OK: false, Error: "全部探测地址均失败", Probes: []egressAttempt{}}
	}
	m := &Manager{}
	rep := m.CurrentEgress(context.Background())
	if rep.OK || rep.Error == "" || rep.Route != "direct" {
		t.Fatalf("report = %+v", rep)
	}
}
