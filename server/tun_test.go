package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

type fakeTunControl struct {
	mu         sync.Mutex
	status     tunproxy.ControlStatus
	shutdowns  int
	selects    []string
	syncs      []string
	syncErr    error
	shutdownEr error
}

func (f *fakeTunControl) Status(context.Context) (tunproxy.ControlStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status, nil
}
func (f *fakeTunControl) Select(_ context.Context, node string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.selects = append(f.selects, node)
	return nil
}
func (f *fakeTunControl) Sync(_ context.Context, path string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.syncErr != nil {
		return f.syncErr
	}
	f.syncs = append(f.syncs, path)
	return nil
}
func (f *fakeTunControl) Shutdown(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shutdowns++
	return f.shutdownEr
}

type fakeTunRuntime struct {
	mu            sync.Mutex
	supported     bool
	discoverInfo  tunproxy.BinaryInfo
	discoverErr   error
	cleanupErr    error
	cleanupCalls  int
	buildInput    tunproxy.ConfigInput
	buildErr      error
	startErr      error
	startCalls    int
	shutdownCalls int
	lastReq       tunproxy.HelperRequest
	ctl           *fakeTunControl
	onStart       func(req tunproxy.HelperRequest)
}

func newFakeTunRuntime() *fakeTunRuntime {
	return &fakeTunRuntime{
		supported:    true,
		discoverInfo: tunproxy.BinaryInfo{MihomoPath: "C:/bin/mihomo.exe", MihomoVersion: "1.19.14", WintunPath: "C:/bin/wintun.dll"},
		buildInput: tunproxy.ConfigInput{
			Pool:     []tunproxy.ProxyEndpoint{{ID: "a", URL: "http://1.2.3.4:8080"}},
			ActiveID: "a",
		},
		ctl: &fakeTunControl{status: tunproxy.ControlStatus{
			State: tunproxy.StateActive, MihomoPID: 55, HelperPID: 66,
			DNSAddr: "127.0.0.1:1053", MihomoVersion: "1.19.14", TUNVerified: true,
		}},
	}
}

func (f *fakeTunRuntime) Supported() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.supported
}
func (f *fakeTunRuntime) Discover(context.Context, string) (tunproxy.BinaryInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.discoverInfo, f.discoverErr
}
func (f *fakeTunRuntime) BuildInput(context.Context, tunproxy.BinaryInfo, string, string) (tunproxy.ConfigInput, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.buildInput, f.buildErr
}
func (f *fakeTunRuntime) Start(_ context.Context, req tunproxy.HelperRequest) (tunproxy.Control, error) {
	f.mu.Lock()
	f.startCalls++
	f.lastReq = req
	err := f.startErr
	ctl := f.ctl
	cb := f.onStart
	f.mu.Unlock()
	if cb != nil {
		cb(req)
	}
	if err != nil {
		return nil, err
	}
	return ctl, nil
}
func (f *fakeTunRuntime) Shutdown(context.Context, tunproxy.Control) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shutdownCalls++
	return nil
}
func (f *fakeTunRuntime) CleanupStale(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cleanupCalls++
	return f.cleanupErr
}

func newTunTestManager(t *testing.T, rt *fakeTunRuntime) *Manager {
	t.Helper()
	m := &Manager{dir: t.TempDir(), globalProxy: "http://u:secret@1.2.3.4:8080"}
	m.tun = newTunManager(m, rt)
	return m
}

func TestTunEnablePreconditions(t *testing.T) {
	cases := []struct {
		name    string
		mutate  func(*fakeTunRuntime, *Manager)
		wantErr string
	}{
		{
			name:    "unsupported",
			mutate:  func(rt *fakeTunRuntime, _ *Manager) { rt.supported = false },
			wantErr: tunproxy.CodeUnsupportedPlatform,
		},
		{
			name:    "no upstream",
			mutate:  func(_ *fakeTunRuntime, m *Manager) { m.globalProxy = "" },
			wantErr: tunproxy.CodeNoUpstreamProxy,
		},
		{
			name: "mihomo missing",
			mutate: func(rt *fakeTunRuntime, _ *Manager) {
				rt.discoverErr = tunproxy.Errorf(tunproxy.CodeMihomoMissing, "missing")
			},
			wantErr: tunproxy.CodeMihomoMissing,
		},
		{
			name: "stale helper",
			mutate: func(rt *fakeTunRuntime, _ *Manager) {
				rt.cleanupErr = tunproxy.Errorf(tunproxy.CodeStaleTunHelper, "stale")
			},
			wantErr: tunproxy.CodeStaleTunHelper,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rt := newFakeTunRuntime()
			m := newTunTestManager(t, rt)
			tc.mutate(rt, m)
			_, err := m.EnableTun(context.Background())
			if tunproxy.CodeOf(err) != tc.wantErr {
				t.Fatalf("err = %v, want %s", err, tc.wantErr)
			}
			if m.TunRequiresProxy() {
				t.Fatal("TunRequiresProxy must be false after failed enable")
			}
			if st := m.TunStatus(); st.State != tunproxy.StateDisabled || st.Enabled {
				t.Fatalf("status after failure = %+v", st)
			}
		})
	}
}

func TestTunEnableDisableLifecycle(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	st, err := m.EnableTun(context.Background())
	if err != nil {
		t.Fatalf("EnableTun: %v", err)
	}
	if st.State != tunproxy.StateActive || !st.Enabled || !m.TunRequiresProxy() {
		t.Fatalf("status = %+v requiresProxy=%v", st, m.TunRequiresProxy())
	}
	if st.UpstreamProxy == "" || strings.Contains(st.UpstreamProxy, "secret") {
		t.Fatalf("upstream_proxy leaked or empty: %q", st.UpstreamProxy)
	}
	if st.RulesSummary.ExemptProxyEndpoints != 1 {
		t.Fatalf("rules summary = %+v", st.RulesSummary)
	}
	if st.HelperPID != 66 || st.MihomoPID != 55 || st.DNSAddr != "127.0.0.1:1053" || st.MihomoVersion != "1.19.14" {
		t.Fatalf("helper diagnostics not filled: %+v", st)
	}
	cfgPath := filepath.Join(m.dir, "tun", "config.yaml")
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("config not written: %v", err)
	}
	if !strings.Contains(string(raw), "MATCH,CTFP-PROXY") || !strings.Contains(string(raw), "tun:") {
		t.Fatalf("config content unexpected:\n%s", raw)
	}
	reqPath := filepath.Join(m.dir, "tun", "helper-request.json")
	var req tunproxy.HelperRequest
	if err := tunproxy.ReadPrivateJSON(reqPath, &req); err != nil {
		t.Fatalf("helper request not written: %v", err)
	}
	if req.Token == "" || req.ControllerSecret == "" || req.ParentPID != os.Getpid() || req.ConfigPath != cfgPath {
		t.Fatalf("helper request = %+v", req)
	}
	if rt.lastReq.Token != req.Token || rt.lastReq.MihomoPath != "C:/bin/mihomo.exe" {
		t.Fatalf("runtime req = %+v", rt.lastReq)
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatalf("DisableTun: %v", err)
	}
	if m.TunRequiresProxy() {
		t.Fatal("TunRequiresProxy must be false after disable")
	}
	if st := m.TunStatus(); st.State != tunproxy.StateDisabled || st.Enabled {
		t.Fatalf("status after disable = %+v", st)
	}
	if rt.shutdownCalls != 1 {
		t.Fatalf("shutdown calls = %d, want 1", rt.shutdownCalls)
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatalf("second DisableTun: %v", err)
	}
	if rt.shutdownCalls != 1 {
		t.Fatalf("idempotent disable called shutdown again: %d", rt.shutdownCalls)
	}
}

func TestTunMonitorMirrorsHelperError(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	m.tun.pollInterval = 5 * time.Millisecond
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	rt.ctl.mu.Lock()
	rt.ctl.status = tunproxy.ControlStatus{
		State: tunproxy.StateError, ErrorCode: tunproxy.CodeMihomoExited,
		Error: "mihomo 异常退出，重启耗尽", MihomoPID: 55, HelperPID: 66,
	}
	rt.ctl.mu.Unlock()
	deadline := time.Now().Add(2 * time.Second)
	for {
		st := m.TunStatus()
		if st.State == tunproxy.StateError && st.ErrorCode == tunproxy.CodeMihomoExited {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("status never mirrored helper error: %+v", st)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !m.TunRequiresProxy() {
		t.Fatal("TunRequiresProxy must stay true in error state until disable")
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := m.TunStatus(); st.State != tunproxy.StateDisabled {
		t.Fatalf("status after disable = %+v", st)
	}
}

func TestTunEnableStartFailureCleansLateHelper(t *testing.T) {
	rt := newFakeTunRuntime()
	rt.startErr = tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 TUN helper 授权/启动超时")
	m := newTunTestManager(t, rt)
	_, err := m.EnableTun(context.Background())
	if tunproxy.CodeOf(err) != tunproxy.CodeStartupTimeout {
		t.Fatalf("err = %v, want startup_timeout", err)
	}
	rt.mu.Lock()
	calls := rt.cleanupCalls
	rt.mu.Unlock()
	if calls < 2 {
		t.Fatalf("CleanupStale calls = %d, want >= 2 (initial + sweep late helper)", calls)
	}
	if m.TunRequiresProxy() {
		t.Fatal("TunRequiresProxy must be false after failed enable")
	}
}

func TestTunEnableActiveIsIdempotent(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	st, err := m.EnableTun(context.Background())
	if err != nil || st.State != tunproxy.StateActive {
		t.Fatalf("second enable = %+v, %v", st, err)
	}
	if rt.startCalls != 1 {
		t.Fatalf("start calls = %d, want 1", rt.startCalls)
	}
	// Simulate a post-active runtime error that keeps desired=true.
	m.tun.mu.Lock()
	m.tun.status.State = tunproxy.StateError
	m.tun.desired = true
	m.tun.mu.Unlock()
	if _, err := m.EnableTun(context.Background()); tunproxy.CodeOf(err) != tunproxy.CodeTunErrorRequiresDisable {
		t.Fatalf("enable in error state err = %v", err)
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatalf("enable after disable: %v", err)
	}
	if rt.startCalls != 2 {
		t.Fatalf("start calls = %d, want 2", rt.startCalls)
	}
}

func proxyGet(proxyAddr, target string) (*http.Response, error) {
	pu, err := url.Parse(proxyAddr)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(pu)}}
	return client.Get(target)
}

func TestTunForwardProxyFailClosed(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "loopback-ok")
	}))
	defer target.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Host == "" {
			http.Error(w, "not a proxy request", http.StatusBadRequest)
			return
		}
		_, _ = io.WriteString(w, "via-upstream")
	}))
	defer upstream.Close()

	m := &Manager{}
	fp, err := newDynamicForwardProxy(func() string { return m.GlobalProxy() })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()
	fp.direct = func() bool { return m.forwardDirectAllowed() }

	m.tunRequireProxy.Store(true)
	resp, err := proxyGet(fp.Addr(), "http://example.invalid/")
	if err != nil {
		t.Fatalf("request through forwarder: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway || resp.Header.Get(EgressErrorHeader) != EgressProxyUnavailable {
		t.Fatalf("fail-closed response: status=%d header=%q", resp.StatusCode, resp.Header.Get(EgressErrorHeader))
	}

	resp, err = proxyGet(fp.Addr(), target.URL)
	if err != nil {
		t.Fatalf("loopback request: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "loopback-ok" {
		t.Fatalf("loopback fail-closed broken: %d %q", resp.StatusCode, body)
	}

	m.tunRequireProxy.Store(false)
	resp, err = proxyGet(fp.Addr(), target.URL)
	if err != nil {
		t.Fatalf("direct request after disable: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "loopback-ok" {
		t.Fatalf("direct request broken: %d %q", resp.StatusCode, body)
	}

	m.mu.Lock()
	m.globalProxy = upstream.URL
	m.mu.Unlock()
	m.tunRequireProxy.Store(true)
	resp, err = proxyGet(fp.Addr(), "http://example.invalid/")
	if err != nil {
		t.Fatalf("upstream request: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "via-upstream" {
		t.Fatalf("upstream forwarding broken: status=%d body=%q", resp.StatusCode, body)
	}
}

func TestTunBlocksClearingGlobalProxy(t *testing.T) {
	newManager := func() *Manager {
		return &Manager{
			globalProxy: "http://a",
			proxyPool: &proxyPoolState{
				active: "a",
				entries: []proxyPoolEntry{{
					ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"},
					RawURL:         "http://a",
				}},
			},
		}
	}
	m := newManager()
	m.tunRequireProxy.Store(true)
	if err := m.SetGlobalProxy(""); !errors.Is(err, ErrTunActiveRequiresProxy) {
		t.Fatalf("SetGlobalProxy(\"\") err = %v", err)
	}
	if err := m.activateProxyID("", "manual-direct"); !errors.Is(err, ErrTunActiveRequiresProxy) {
		t.Fatalf("activateProxyID(\"\") err = %v", err)
	}
	m.proxyPool.mu.Lock()
	err := m.applyActiveProxyLocked("", "manual")
	m.proxyPool.mu.Unlock()
	if !errors.Is(err, ErrTunActiveRequiresProxy) {
		t.Fatalf("applyActiveProxyLocked(\"\") err = %v", err)
	}
	if m.GlobalProxy() != "http://a" {
		t.Fatalf("global proxy changed: %q", m.GlobalProxy())
	}

	m2 := newManager()
	m2.tunRequireProxy.Store(false)
	if err := m2.activateProxyID("", "manual-direct"); err != nil {
		t.Fatalf("clear after tun disabled: %v", err)
	}
	if m2.GlobalProxy() != "" {
		t.Fatalf("global proxy not cleared: %q", m2.GlobalProxy())
	}
}

func TestTunHandlersStatusCodeAndSecrets(t *testing.T) {
	rt := newFakeTunRuntime()
	m := newTunTestManager(t, rt)
	if _, err := m.EnableTun(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := &Server{m: m}

	w := httptest.NewRecorder()
	s.getTunStatus(w, httptest.NewRequest(http.MethodGet, "/api/tun/status", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status code = %d", w.Code)
	}
	body := w.Body.String()
	if strings.Contains(body, "secret") || strings.Contains(body, rt.lastReq.Token) {
		t.Fatalf("status leaked secret/token: %s", body)
	}
	if !strings.Contains(body, `"state":"active"`) {
		t.Fatalf("status body = %s", body)
	}

	w = httptest.NewRecorder()
	s.setEgressDirect(w, httptest.NewRequest(http.MethodPost, "/api/egress/direct", nil))
	if w.Code != http.StatusConflict {
		t.Fatalf("egress direct code = %d body=%s", w.Code, w.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["code"] != tunproxy.CodeTunActiveRequiresProxy || payload["error_code"] != tunproxy.CodeTunActiveRequiresProxy {
		t.Fatalf("egress direct payload = %v", payload)
	}

	// unsupported runtime enable returns non-2xx with error_code
	rt2 := newFakeTunRuntime()
	rt2.supported = false
	m2 := newTunTestManager(t, rt2)
	s2 := &Server{m: m2}
	w = httptest.NewRecorder()
	s2.enableTun(w, httptest.NewRequest(http.MethodPost, "/api/tun/enable", nil))
	if w.Code < 400 {
		t.Fatalf("unsupported enable code = %d body=%s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["error_code"] != tunproxy.CodeUnsupportedPlatform {
		t.Fatalf("unsupported payload = %v", payload)
	}

	w = httptest.NewRecorder()
	s.disableTun(w, httptest.NewRequest(http.MethodPost, "/api/tun/disable", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"state":"disabled"`) {
		t.Fatalf("disable handler = %d %s", w.Code, w.Body.String())
	}
}

func TestPutProxyPoolMutationsBlockedWhileTun(t *testing.T) {
	newManager := func(entries []proxyPoolEntry, active string) *Manager {
		m := &Manager{globalProxy: "http://a", proxyPool: &proxyPoolState{active: active, entries: entries}}
		m.proxyPoolConfigured.Store(len(entries) > 0)
		m.tunRequireProxy.Store(true)
		return m
	}
	entryA := proxyPoolEntry{ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"}, RawURL: "http://a"}

	t.Run("delete last member", func(t *testing.T) {
		m := newManager([]proxyPoolEntry{entryA}, "a")
		s := &Server{m: m}
		req := httptest.NewRequest(http.MethodDelete, "/api/settings/proxy-pool/a", nil)
		req.SetPathValue("id", "a")
		w := httptest.NewRecorder()
		s.deleteProxyPool(w, req)
		if w.Code != http.StatusConflict {
			t.Fatalf("delete code = %d body=%s", w.Code, w.Body.String())
		}
		if m.GlobalProxy() != "http://a" || len(m.proxyPoolEntries()) != 1 || m.proxyPoolActiveID() != "a" {
			t.Fatalf("pool mutated despite gate: proxy=%q entries=%v active=%q", m.GlobalProxy(), m.proxyPoolEntries(), m.proxyPoolActiveID())
		}
	})

	t.Run("disable last member", func(t *testing.T) {
		m := newManager([]proxyPoolEntry{entryA}, "a")
		s := &Server{m: m}
		req := httptest.NewRequest(http.MethodPatch, "/api/settings/proxy-pool/a", strings.NewReader(`{"enabled":false}`))
		req.SetPathValue("id", "a")
		w := httptest.NewRecorder()
		s.updateProxyPool(w, req)
		if w.Code != http.StatusConflict {
			t.Fatalf("update code = %d body=%s", w.Code, w.Body.String())
		}
		if m.GlobalProxy() != "http://a" || len(m.proxyPoolEntries()) != 1 || !m.proxyPoolEntries()[0].Enabled {
			t.Fatalf("pool mutated despite gate: proxy=%q entries=%+v", m.GlobalProxy(), m.proxyPoolEntries())
		}
	})

	t.Run("import empty pool", func(t *testing.T) {
		m := &Manager{globalProxy: "http://a", proxyPool: &proxyPoolState{}}
		m.tunRequireProxy.Store(true)
		s := &Server{m: m}
		req := httptest.NewRequest(http.MethodPost, "/api/settings/proxy-pool/import", strings.NewReader(`{"text":""}`))
		w := httptest.NewRecorder()
		s.importProxyPool(w, req)
		if w.Code != http.StatusConflict {
			t.Fatalf("import code = %d body=%s", w.Code, w.Body.String())
		}
		if m.GlobalProxy() != "http://a" {
			t.Fatalf("global proxy cleared: %q", m.GlobalProxy())
		}
	})
}

func TestPutSettingsGlobalProxyEmptyBlockedWhileTun(t *testing.T) {
	m := &Manager{globalProxy: "http://a", proxyPool: &proxyPoolState{active: "a", entries: []proxyPoolEntry{{
		ProxyPoolEntry: ProxyPoolEntry{ID: "a", Enabled: true, Health: "healthy"}, RawURL: "http://a",
	}}}}
	m.tunRequireProxy.Store(true)
	s := &Server{m: m}
	w := httptest.NewRecorder()
	s.putSettings(w, httptest.NewRequest(http.MethodPut, "/api/settings", strings.NewReader(`{"global_proxy":""}`)))
	if w.Code != http.StatusConflict {
		t.Fatalf("putSettings code = %d body=%s", w.Code, w.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["code"] != tunproxy.CodeTunActiveRequiresProxy || payload["error_code"] != tunproxy.CodeTunActiveRequiresProxy {
		t.Fatalf("payload = %v", payload)
	}
	if m.GlobalProxy() != "http://a" {
		t.Fatalf("global proxy changed: %q", m.GlobalProxy())
	}
}

func TestPutTunSettingsPersistsPath(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("postgres unavailable: %v", err)
	}
	defer m.Close()
	s := &Server{m: m}
	w := httptest.NewRecorder()
	s.putTunSettings(w, httptest.NewRequest(http.MethodPut, "/api/tun/settings", strings.NewReader(`{"mihomo_path":"C:/bin/mihomo.exe"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("put settings code = %d body=%s", w.Code, w.Body.String())
	}
	var st tunproxy.Status
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if st.MihomoConfiguredPath != "C:/bin/mihomo.exe" {
		t.Fatalf("status = %+v", st)
	}
	w = httptest.NewRecorder()
	s.getTunStatus(w, httptest.NewRequest(http.MethodGet, "/api/tun/status", nil))
	if !strings.Contains(w.Body.String(), `"mihomo_configured_path":"C:/bin/mihomo.exe"`) {
		t.Fatalf("status handler missing configured path: %s", w.Body.String())
	}
	w = httptest.NewRecorder()
	s.putTunSettings(w, httptest.NewRequest(http.MethodPut, "/api/tun/settings", strings.NewReader(`{"mihomo_path":""}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("clear settings code = %d", w.Code)
	}
	m.tun.mu.Lock()
	_ = time.Now()
	m.tun.mu.Unlock()
	if m.TunStatus().MihomoConfiguredPath != "" {
		t.Fatalf("configured path not cleared: %q", m.TunStatus().MihomoConfiguredPath)
	}
}
