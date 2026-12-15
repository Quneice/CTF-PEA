package server

import (
	"context"
	"net"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

type runtimeTestBackend struct {
	mu        sync.Mutex
	shutdowns int
	onShut    func()
}

func (b *runtimeTestBackend) Status() tunproxy.ControlStatus {
	return tunproxy.ControlStatus{State: tunproxy.StateActive}
}
func (b *runtimeTestBackend) Select(context.Context, string) error { return nil }
func (b *runtimeTestBackend) Sync(context.Context, string) error   { return nil }
func (b *runtimeTestBackend) Shutdown() {
	b.mu.Lock()
	b.shutdowns++
	cb := b.onShut
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
}

func helperPortFromURL(t *testing.T, raw string) int {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	_, ps, err := net.SplitHostPort(u.Host)
	if err != nil {
		t.Fatal(err)
	}
	p, err := strconv.Atoi(ps)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDefaultTunRuntimeSupportedByPlatform(t *testing.T) {
	rt := newDefaultTunRuntime(&Manager{}).(*defaultTunRuntime)
	if got, want := rt.Supported(), runtime.GOOS == "windows"; got != want {
		t.Fatalf("Supported() = %v, want %v", got, want)
	}
}

func TestCleanupStaleShutsDownHelper(t *testing.T) {
	dir := t.TempDir()
	m := &Manager{dir: dir}
	tunDir := filepath.Join(dir, "tun")
	if err := os.MkdirAll(tunDir, 0o700); err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	reqPath := filepath.Join(tunDir, "helper-request.json")
	if err := os.WriteFile(reqPath, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	backend := &runtimeTestBackend{}
	backend.onShut = func() { _ = os.Remove(statePath) }
	srv := httptest.NewServer(tunproxy.NewControlHandler("tok", backend))
	defer srv.Close()
	if err := tunproxy.WritePrivateJSON(statePath, tunproxy.HelperState{
		Port: helperPortFromURL(t, srv.URL), Token: "tok", State: tunproxy.StateActive,
	}); err != nil {
		t.Fatal(err)
	}
	rt := &defaultTunRuntime{
		m:              m,
		pollInterval:   5 * time.Millisecond,
		cleanupTimeout: 200 * time.Millisecond,
		now:            time.Now,
	}
	if err := rt.CleanupStale(context.Background()); err != nil {
		t.Fatalf("CleanupStale: %v", err)
	}
	backend.mu.Lock()
	shutdowns := backend.shutdowns
	backend.mu.Unlock()
	if shutdowns != 1 {
		t.Fatalf("shutdown calls = %d, want 1", shutdowns)
	}
	if _, err := os.Stat(statePath); !os.IsNotExist(err) {
		t.Fatalf("state file not removed: %v", err)
	}
	if _, err := os.Stat(reqPath); !os.IsNotExist(err) {
		t.Fatalf("request file not removed: %v", err)
	}
}

func TestCleanupStaleAliveReturnsStaleError(t *testing.T) {
	dir := t.TempDir()
	m := &Manager{dir: dir}
	tunDir := filepath.Join(dir, "tun")
	if err := os.MkdirAll(tunDir, 0o700); err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(tunDir, "helper-state.json")
	backend := &runtimeTestBackend{}
	srv := httptest.NewServer(tunproxy.NewControlHandler("tok", backend))
	defer srv.Close()
	if err := tunproxy.WritePrivateJSON(statePath, tunproxy.HelperState{
		Port: helperPortFromURL(t, srv.URL), Token: "tok", State: tunproxy.StateActive,
	}); err != nil {
		t.Fatal(err)
	}
	rt := &defaultTunRuntime{
		m:              m,
		pollInterval:   5 * time.Millisecond,
		cleanupTimeout: 30 * time.Millisecond,
		now:            time.Now,
	}
	err := rt.CleanupStale(context.Background())
	if tunproxy.CodeOf(err) != tunproxy.CodeStaleTunHelper {
		t.Fatalf("err = %v, want %s", err, tunproxy.CodeStaleTunHelper)
	}
	if _, statErr := os.Stat(statePath); statErr != nil {
		t.Fatalf("state file should remain: %v", statErr)
	}
}

func TestCleanupStalePortZeroIsDebris(t *testing.T) {
	dir := t.TempDir()
	m := &Manager{dir: dir}
	tunDir := filepath.Join(dir, "tun")
	if err := os.MkdirAll(tunDir, 0o700); err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(tunDir, "helper-state.json")
	if err := tunproxy.WritePrivateJSON(statePath, tunproxy.HelperState{
		Port: 0, Token: "", State: tunproxy.StateError, ErrorCode: tunproxy.CodeHelperFailed,
	}); err != nil {
		t.Fatal(err)
	}
	rt := &defaultTunRuntime{
		m:              m,
		pollInterval:   5 * time.Millisecond,
		cleanupTimeout: 30 * time.Millisecond,
		now:            time.Now,
	}
	if err := rt.CleanupStale(context.Background()); err != nil {
		t.Fatalf("CleanupStale Port=0 debris: %v", err)
	}
	if _, err := os.Stat(statePath); !os.IsNotExist(err) {
		t.Fatalf("Port=0 state file not removed: %v", err)
	}
}

func TestStartTimeout(t *testing.T) {
	dir := t.TempDir()
	req := tunproxy.HelperRequest{
		MihomoPath:            "C:/bin/mihomo.exe",
		ConfigPath:            filepath.Join(dir, "tun", "config.yaml"),
		DataDir:               dir,
		Token:                 "tok",
		ControllerAddr:        "127.0.0.1:1",
		ControllerSecret:      "sec",
		DNSListenAddr:         "127.0.0.1:1053",
		ParentPID:             1,
		StartupTimeoutSeconds: 1,
	}
	var launches int32
	rt := &defaultTunRuntime{
		supportedFn:  func() bool { return true },
		exePath:      func() (string, error) { return "C:/helper.exe", nil },
		launch:       func(string, []string) error { atomic.AddInt32(&launches, 1); return nil },
		pollInterval: 5 * time.Millisecond,
		now:          time.Now,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	ctl, err := rt.Start(ctx, req)
	if ctl != nil || tunproxy.CodeOf(err) != tunproxy.CodeStartupTimeout {
		t.Fatalf("Start = %v, %v; want startup_timeout", ctl, err)
	}
	if atomic.LoadInt32(&launches) != 1 {
		t.Fatalf("launch calls = %d, want 1", atomic.LoadInt32(&launches))
	}
	if _, err := os.Stat(filepath.Join(dir, "tun", "helper-request.json")); err != nil {
		t.Fatalf("helper request not written: %v", err)
	}
}

func TestCleanupStaleOnStartupBlocksEnable(t *testing.T) {
	rt := newFakeTunRuntime()
	rt.cleanupErr = tunproxy.Errorf(tunproxy.CodeStaleTunHelper, "stale helper alive")
	m := newTunTestManager(t, rt)
	m.tun.CleanupStaleOnStartup(context.Background())
	st := m.TunStatus()
	if st.State != tunproxy.StateError || st.ErrorCode != tunproxy.CodeStaleTunHelper {
		t.Fatalf("status after startup cleanup = %+v", st)
	}
	rt.cleanupErr = nil
	if _, err := m.EnableTun(context.Background()); tunproxy.CodeOf(err) != tunproxy.CodeStaleTunHelper {
		t.Fatalf("enable after stale startup err = %v, want %s", err, tunproxy.CodeStaleTunHelper)
	}
	if err := m.DisableTun(context.Background()); err != nil {
		t.Fatalf("disable: %v", err)
	}
	if st := m.TunStatus(); st.State != tunproxy.StateDisabled {
		t.Fatalf("status after disable = %+v", st)
	}
}
