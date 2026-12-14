package server

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/Quneice/CTF-PEA/traffic"
)

func TestCaptureForwardTarget(t *testing.T) {
	cases := []struct {
		name        string
		trafficOn   bool
		mitmAddr    string
		globalProxy string
		want        string
	}{
		{"capture on routes to MITM", true, "http://127.0.0.1:18888", "http://10.0.0.1:7890", "http://127.0.0.1:18888"},
		{"capture on without MITM falls back to global", true, "", "http://10.0.0.1:7890", "http://10.0.0.1:7890"},
		{"capture off routes to global", false, "http://127.0.0.1:18888", "http://10.0.0.1:7890", "http://10.0.0.1:7890"},
		{"capture off without global is direct", false, "http://127.0.0.1:18888", "", ""},
		{"whitespace is trimmed", false, "  ", "  http://10.0.0.1:7890  ", "http://10.0.0.1:7890"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := captureForwardTarget(tc.trafficOn, tc.mitmAddr, tc.globalProxy); got != tc.want {
				t.Fatalf("captureForwardTarget(%v, %q, %q) = %q, want %q",
					tc.trafficOn, tc.mitmAddr, tc.globalProxy, got, tc.want)
			}
		})
	}
}

func TestAgentBashProxyAddrUsesCaptureForwarder(t *testing.T) {
	fp, err := newDynamicForwardProxy(func() string { return "" })
	if err != nil {
		t.Fatalf("new forwarder: %v", err)
	}
	defer fp.Close()

	m := &Manager{captureForwardProxy: fp}
	if got := m.AgentBashProxyAddr(); got != fp.Addr() {
		t.Fatalf("AgentBashProxyAddr() = %q, want capture forwarder %q", got, fp.Addr())
	}
}

func TestAgentBashProxyAddrFallsBack(t *testing.T) {
	m := &Manager{}
	m.globalProxy = "http://127.0.0.1:7897"
	if got := m.AgentBashProxyAddr(); got != m.ProxyAddr() {
		t.Fatalf("AgentBashProxyAddr() = %q, want fallback ProxyAddr() %q", got, m.ProxyAddr())
	}
}

func TestAgentBashCA(t *testing.T) {
	m := &Manager{agentCABundle: "/data/traffic/_ca/agent-ca-bundle.pem"}
	if got := m.AgentBashCA(); got != m.agentCABundle {
		t.Fatalf("AgentBashCA() = %q, want bundle path %q", got, m.agentCABundle)
	}

	// Without a bundle (or MITM CA) the fallback is empty, i.e. no CA injection.
	m = &Manager{}
	if got := m.AgentBashCA(); got != "" {
		t.Fatalf("AgentBashCA() = %q, want empty fallback", got)
	}
}

func TestInitAgentEgressBuildsForwarderAndBundle(t *testing.T) {
	dir := t.TempDir()
	tr, err := traffic.Open(filepath.Join(dir, "traffic"), "127.0.0.1:0")
	if err != nil {
		t.Fatalf("open traffic: %v", err)
	}
	t.Cleanup(func() { _ = tr.Close() })

	m := &Manager{dir: dir, traffic: tr}
	m.initAgentEgress()
	if m.captureForwardProxy == nil {
		t.Fatal("initAgentEgress did not create the capture forwarder")
	}
	t.Cleanup(func() { _ = m.captureForwardProxy.Close() })

	if m.agentCABundle == "" {
		t.Fatal("initAgentEgress did not build the combined CA bundle")
	}
	if _, err := os.Stat(m.agentCABundle); err != nil {
		t.Fatalf("combined CA bundle missing: %v", err)
	}
	if got := m.AgentBashCA(); got != m.agentCABundle {
		t.Fatalf("AgentBashCA() = %q, want %q", got, m.agentCABundle)
	}
	if got := m.AgentBashProxyAddr(); got != m.captureForwardProxy.Addr() {
		t.Fatalf("AgentBashProxyAddr() = %q, want %q", got, m.captureForwardProxy.Addr())
	}
}

// TestCaptureForwardProxySwitchesPerRequest proves the routing is resolved per
// request/connection: a live upstream switch takes effect without rebuilding
// the forwarder or its clients.
func TestCaptureForwardProxySwitchesPerRequest(t *testing.T) {
	fakeProxy := func(name string, hits *atomic.Int32) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			_, _ = fmt.Fprint(w, name)
		}))
	}
	var hitsA, hitsB atomic.Int32
	a := fakeProxy("A", &hitsA)
	defer a.Close()
	b := fakeProxy("B", &hitsB)
	defer b.Close()

	var upstream atomic.Value
	upstream.Store(a.URL)
	fp, err := newDynamicForwardProxy(func() string { return upstream.Load().(string) })
	if err != nil {
		t.Fatalf("new forwarder: %v", err)
	}
	fp.direct = func() bool { return false }
	defer fp.Close()

	proxyURL, err := url.Parse(fp.Addr())
	if err != nil {
		t.Fatalf("parse forwarder addr: %v", err)
	}
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}}
	get := func() string {
		t.Helper()
		resp, err := client.Get("http://target.invalid/probe")
		if err != nil {
			t.Fatalf("GET via forwarder: %v", err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("read body: %v", err)
		}
		return string(body)
	}

	if got := get(); got != "A" {
		t.Fatalf("first request routed to %q, want A", got)
	}
	upstream.Store(b.URL)
	if got := get(); got != "B" {
		t.Fatalf("request after switch routed to %q, want B (per-request resolution)", got)
	}
	if hitsA.Load() == 0 || hitsB.Load() == 0 {
		t.Fatalf("hit counts = A:%d B:%d, want both upstreams exercised", hitsA.Load(), hitsB.Load())
	}
}
