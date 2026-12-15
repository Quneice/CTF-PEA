package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

func TestBuildLLMTargets(t *testing.T) {
	profiles := []*db.LLMProfile{
		{ID: 1, Name: "main", BaseURL: "https://api.openai.com/v1", Proxy: "http://1.2.3.4:3128"},
		{ID: 2, Name: "judge", Format: "jev", BaseURL: "https://judge.example.com/v1", Proxy: ""},
		{ID: 3, Name: "dup", BaseURL: "https://api.openai.com/v1/chat"},
		{ID: 4, Name: "bad", BaseURL: "not-a-url"},
	}
	got := buildLLMTargets(profiles, "https://api.openai.com/v1/", "socks5://5.6.7.8:1080")
	wantHosts := []string{"api.openai.com", "judge.example.com"}
	if strings.Join(got.Hosts, ",") != strings.Join(wantHosts, ",") {
		t.Fatalf("hosts = %v, want %v", got.Hosts, wantHosts)
	}
	var proxyURLs []string
	for _, p := range got.Proxies {
		proxyURLs = append(proxyURLs, p.URL)
	}
	if strings.Join(proxyURLs, ",") != "http://1.2.3.4:3128,socks5://5.6.7.8:1080" {
		t.Fatalf("proxies = %v", proxyURLs)
	}
}

func tunTestManagerWithPool(t *testing.T, entries []proxyPoolEntry, active string) *Manager {
	t.Helper()
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	m.proxyPool = &proxyPoolState{active: active, entries: entries}
	m.proxyPoolConfigured.Store(len(entries) > 0)
	if active != "" {
		for _, e := range entries {
			if e.ID == active {
				m.globalProxy = e.RawURL
			}
		}
	}
	m.tunResolveLocalProcess = func(_ context.Context, port int) (tunproxy.LocalProcess, error) {
		return tunproxy.LocalProcess{Name: "clash-verge.exe"}, nil
	}
	return m
}

func TestCollectTunConfigInputPoolAndLLM(t *testing.T) {
	entries := []proxyPoolEntry{
		{ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"}, RawURL: "http://u:secret@1.2.3.4:8080"},
		{ProxyPoolEntry: ProxyPoolEntry{ID: "b", Enabled: true, Health: "healthy"}, RawURL: "socks5://127.0.0.1:7897"},
	}
	m := tunTestManagerWithPool(t, entries, "a")
	input, err := m.collectTunConfigInput(context.Background(), tunproxy.BinaryInfo{}, "127.0.0.1:19090", "127.0.0.1:1053")
	if err != nil {
		t.Fatalf("collect: %v", err)
	}
	if input.ActiveID != "a" || len(input.Pool) != 2 || input.ControllerAddr != "127.0.0.1:19090" || input.DNSListenAddr != "127.0.0.1:1053" {
		t.Fatalf("input = %+v", input)
	}
	if input.Pool[0].Process != nil {
		t.Fatalf("remote proxy must not have local process: %+v", input.Pool[0])
	}
	if input.Pool[1].Process == nil || input.Pool[1].Process.Name != "clash-verge.exe" {
		t.Fatalf("local proxy process not resolved: %+v", input.Pool[1])
	}
	if len(input.ProxyDNS) == 0 || len(input.DirectDNS) == 0 || input.Stack != "system" {
		t.Fatalf("defaults missing: %+v", input)
	}
}

func TestCollectRejectsUnresolvedLocalProxy(t *testing.T) {
	entries := []proxyPoolEntry{
		{ProxyPoolEntry: ProxyPoolEntry{ID: "b", Enabled: true, Health: "healthy"}, RawURL: "http://127.0.0.1:7897"},
	}
	m := tunTestManagerWithPool(t, entries, "b")
	m.tunResolveLocalProcess = func(context.Context, int) (tunproxy.LocalProcess, error) {
		return tunproxy.LocalProcess{}, tunproxy.Errorf(tunproxy.CodeLocalProxyProcessUnresolved, "no process")
	}
	_, err := m.collectTunConfigInput(context.Background(), tunproxy.BinaryInfo{}, "127.0.0.1:1", "127.0.0.1:2")
	if tunproxy.CodeOf(err) != tunproxy.CodeLocalProxyProcessUnresolved {
		t.Fatalf("err = %v, want %s", err, tunproxy.CodeLocalProxyProcessUnresolved)
	}
}

func TestSyncTunConfigReloadsAndSelects(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	m.proxyPool = &proxyPoolState{active: "a", entries: []proxyPoolEntry{
		{ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"}, RawURL: "http://1.2.3.4:8080"},
	}}
	m.proxyPoolConfigured.Store(true)
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	rt.mu.Lock()
	rt.buildInput = tunproxy.ConfigInput{
		Pool:     []tunproxy.ProxyEndpoint{{ID: "b", URL: "http://5.6.7.8:8080"}},
		ActiveID: "b",
	}
	rt.mu.Unlock()
	if err := m.syncTunConfig(context.Background()); err != nil {
		t.Fatalf("syncTunConfig: %v", err)
	}
	ctl := rt.ctl
	ctl.mu.Lock()
	syncs := append([]string(nil), ctl.syncs...)
	selects := append([]string(nil), ctl.selects...)
	ctl.mu.Unlock()
	cfgPath := filepath.Join(m.dir, "tun", "config.yaml")
	if len(syncs) != 1 || syncs[0] != cfgPath {
		t.Fatalf("syncs = %v, want [%s]", syncs, cfgPath)
	}
	if len(selects) != 1 || selects[0] != tunproxy.NodeName("b") {
		t.Fatalf("selects = %v", selects)
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), tunproxy.NodeName("b")) {
		t.Fatalf("config not rewritten with new node:\n%s", raw)
	}
	if st := m.TunStatus(); st.State != tunproxy.StateActive {
		t.Fatalf("status after sync = %+v", st)
	}
}

func TestTunActiveSelectionHook(t *testing.T) {
	entries := []proxyPoolEntry{
		{ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"}, RawURL: "http://a:8080"},
		{ProxyPoolEntry: ProxyPoolEntry{ID: "b", Enabled: true, Health: "healthy"}, RawURL: "http://b:8080"},
	}
	m := tunTestManagerWithPool(t, entries, "a")
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	m.tunOnActiveChanged("b")
	ctl := m.tun.rt.(*fakeTunRuntime).ctl
	ctl.mu.Lock()
	selects := append([]string(nil), ctl.selects...)
	ctl.mu.Unlock()
	if len(selects) != 1 || selects[0] != tunproxy.NodeName("b") {
		t.Fatalf("selects = %v", selects)
	}
}

func TestTunSyncErrorMarksError(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	rt.ctl.mu.Lock()
	rt.ctl.syncErr = errors.New("reload boom")
	rt.ctl.mu.Unlock()
	err := m.syncTunConfig(context.Background())
	if tunproxy.CodeOf(err) != tunproxy.CodeMihomoReloadFailed {
		t.Fatalf("err = %v, want %s", err, tunproxy.CodeMihomoReloadFailed)
	}
	st := m.TunStatus()
	if st.State != tunproxy.StateError || st.ErrorCode != tunproxy.CodeMihomoReloadFailed {
		t.Fatalf("status = %+v", st)
	}
	if !m.TunRequiresProxy() {
		t.Fatal("TunRequiresProxy must stay true in error state until disable")
	}
}

func TestNonLLMProxiesIgnoredWhileTun(t *testing.T) {
	fp, err := newDynamicForwardProxy(func() string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()
	m := &Manager{forwardProxy: fp, webSearchOn: true, webSearchBackend: "ddgs", webSearchProxy: "http://other:1"}
	m.tunRequireProxy.Store(true)
	opts := m.WebSearchOpts()
	if opts.Proxy != fp.Addr() {
		t.Fatalf("WebSearchOpts proxy = %q, want %q", opts.Proxy, fp.Addr())
	}
	s := &Server{m: m}
	if got := s.featureProxy("http://other:1"); got != "" {
		t.Fatalf("featureProxy = %q, want empty under TUN", got)
	}
	if got := s.effectiveUpdateProxy("http://other:1"); got != fp.Addr() {
		t.Fatalf("effectiveUpdateProxy = %q, want %q", got, fp.Addr())
	}
	tr := s.httpProxyTransport(httpExec{Proxy: "http://other:1"})
	if tr == nil {
		t.Fatal("httpProxyTransport returned nil")
	}
	pu, err := tr.Proxy(&http.Request{URL: mustParseURL(t, "http://target.invalid/")})
	if err != nil || pu == nil {
		t.Fatalf("transport proxy = %v, %v", pu, err)
	}
	if pu.String() != fp.Addr() {
		t.Fatalf("transport proxy = %q, want %q", pu.String(), fp.Addr())
	}
}

func TestNonLLMProxiesRestoredWhenTunOff(t *testing.T) {
	m := &Manager{webSearchOn: true, webSearchBackend: "ddgs", webSearchProxy: "http://other:1"}
	opts := m.WebSearchOpts()
	if opts.Proxy != "http://other:1" {
		t.Fatalf("WebSearchOpts proxy = %q", opts.Proxy)
	}
	s := &Server{m: m}
	if got := s.featureProxy("http://other:1"); got != "http://other:1" {
		t.Fatalf("featureProxy = %q", got)
	}
	if got := s.effectiveUpdateProxy("http://other:1"); got != "http://other:1" {
		t.Fatalf("effectiveUpdateProxy = %q", got)
	}
	tr := s.httpProxyTransport(httpExec{Proxy: "http://other:1"})
	if tr == nil {
		t.Fatal("httpProxyTransport nil")
	}
	pu, err := tr.Proxy(&http.Request{URL: mustParseURL(t, "http://target.invalid/")})
	if err != nil || pu == nil || pu.Host != "other:1" {
		t.Fatalf("transport proxy = %v, %v", pu, err)
	}
}

func TestTunWritesDNSStateFile(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	st, err := m.EnableTun(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var state struct {
		Active  bool   `json:"active"`
		DNSAddr string `json:"dns_addr"`
	}
	if err := tunproxy.ReadPrivateJSON(m.TunDNSStatePath(), &state); err != nil {
		t.Fatalf("dns state read: %v", err)
	}
	if !state.Active || state.DNSAddr != st.DNSAddr {
		t.Fatalf("dns state = %+v, status dns=%q", state, st.DNSAddr)
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := tunproxy.ReadPrivateJSON(m.TunDNSStatePath(), &state); err != nil {
		t.Fatalf("dns state after disable: %v", err)
	}
	if state.Active {
		t.Fatalf("dns state after disable = %+v", state)
	}
}

func mustParseURL(t *testing.T, target string) *url.URL {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	return u
}
