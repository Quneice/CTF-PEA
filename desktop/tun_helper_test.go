package desktop

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

type helperFakeProc struct {
	exit  chan struct{}
	once  sync.Once
	stops int32
}

func newHelperFakeProc() *helperFakeProc {
	return &helperFakeProc{exit: make(chan struct{})}
}
func (p *helperFakeProc) kill() {
	p.once.Do(func() { close(p.exit) })
}
func (p *helperFakeProc) wait() error {
	<-p.exit
	return nil
}
func (p *helperFakeProc) stop() error {
	atomic.AddInt32(&p.stops, 1)
	p.kill()
	return nil
}

func newFakeMihomoController(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sec" {
			http.Error(w, "unauth", http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/version":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"version":"v1.19.14"}`)
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/proxies/"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPut && r.URL.Path == "/configs":
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
}

func helperTestRequest(t *testing.T, dir, controllerURL string) tunproxy.HelperRequest {
	t.Helper()
	return tunproxy.HelperRequest{
		MihomoPath:            "C:/bin/mihomo.exe",
		ConfigPath:            filepath.Join(dir, "tun", "config.yaml"),
		DataDir:               dir,
		Token:                 "tok",
		ControllerAddr:        strings.TrimPrefix(controllerURL, "http://"),
		ControllerSecret:      "sec",
		DNSListenAddr:         "127.0.0.1:1053",
		ParentPID:             os.Getpid(),
		StartupTimeoutSeconds: 2,
	}
}

func baseHelperDeps(start func(ctx context.Context, bin, dataDir, configPath string, logw io.Writer) (int, func() error, func() error, error)) helperDeps {
	var snapCalls int32
	return helperDeps{
		StartMihomo: start,
		SnapshotAdapters: func() (tunproxy.AdapterSnapshot, error) {
			if atomic.AddInt32(&snapCalls, 1) == 1 {
				return tunproxy.AdapterSnapshot{{Index: 1, Name: "Ethernet"}}, nil
			}
			return tunproxy.AdapterSnapshot{{Index: 1, Name: "Ethernet"}, {Index: 7, Name: "Mihomo"}}, nil
		},
		RouteEntries: func() ([]tunproxy.RouteEntry, error) {
			return []tunproxy.RouteEntry{
				{InterfaceIndex: 7, Destination: netip.MustParsePrefix("0.0.0.0/1")},
				{InterfaceIndex: 7, Destination: netip.MustParsePrefix("128.0.0.0/1")},
			}, nil
		},
		WaitParent:   func(int) <-chan struct{} { return make(chan struct{}) },
		Now:          time.Now,
		Backoff:      []time.Duration{5 * time.Millisecond, 5 * time.Millisecond, 5 * time.Millisecond},
		PollInterval: 5 * time.Millisecond,
		LogWriter:    io.Discard,
	}
}

func waitHelperStatus(t *testing.T, client *tunproxy.ControlClient, pred func(tunproxy.ControlStatus) bool) tunproxy.ControlStatus {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	var last tunproxy.ControlStatus
	var lastErr error
	for time.Now().Before(deadline) {
		st, err := client.Status(context.Background())
		if err == nil {
			last, lastErr = st, nil
			if pred(st) {
				return st
			}
		} else {
			lastErr = err
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("helper status not reached: last=%+v err=%v", last, lastErr)
	return last
}

func waitHelperExit(t *testing.T, done <-chan int) int {
	t.Helper()
	select {
	case code := <-done:
		return code
	case <-time.After(2 * time.Second):
		t.Fatal("runTunHelper did not return")
		return 1
	}
}

func TestRunTunHelperLifecycle(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	proc := newHelperFakeProc()
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		return 101, proc.wait, proc.stop, nil
	})
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready

	resp, err := http.Get("http://" + addr + "/status")
	if err != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %v, %v", resp, err)
	}
	_ = resp.Body.Close()

	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateActive })
	if !st.TUNVerified || st.MihomoPID != 101 || st.DNSAddr != req.DNSListenAddr {
		t.Fatalf("status = %+v", st)
	}
	var state tunproxy.HelperState
	if err := tunproxy.ReadPrivateJSON(statePath, &state); err != nil {
		t.Fatalf("state file: %v", err)
	}
	if state.State != tunproxy.StateActive || !state.TUNVerified || state.Token != req.Token || state.Port == 0 || state.MihomoPID != 101 {
		t.Fatalf("persisted state = %+v", state)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	err = client.Shutdown(shCtx)
	cancel()
	if err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
	if got := atomic.LoadInt32(&proc.stops); got != 1 {
		t.Fatalf("stop calls = %d, want 1", got)
	}
	if _, err := os.Stat(statePath); !os.IsNotExist(err) {
		t.Fatalf("state file not removed: %v", err)
	}
}

func TestRunTunHelperReadinessFailure(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	req.StartupTimeoutSeconds = 1
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	proc := newHelperFakeProc()
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		return 101, proc.wait, proc.stop, nil
	})
	deps.SnapshotAdapters = func() (tunproxy.AdapterSnapshot, error) {
		return tunproxy.AdapterSnapshot{{Index: 1, Name: "Ethernet"}}, nil
	}
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateError })
	if st.ErrorCode != tunproxy.CodeTunSetupFailed || st.TUNVerified {
		t.Fatalf("status = %+v", st)
	}
	var state tunproxy.HelperState
	if err := tunproxy.ReadPrivateJSON(statePath, &state); err != nil || state.ErrorCode != tunproxy.CodeTunSetupFailed {
		t.Fatalf("state = %+v err=%v", state, err)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	_ = client.Shutdown(shCtx)
	cancel()
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
	if atomic.LoadInt32(&proc.stops) == 0 {
		t.Fatal("failed mihomo process was not stopped")
	}
}

func TestRunTunHelperRequiresIPv6WhenBaselineHasIPv6(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	req.StartupTimeoutSeconds = 1
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	proc := newHelperFakeProc()
	var started atomic.Bool
	deps := baseHelperDeps(func(ctx context.Context, bin, dataDir, configPath string, logw io.Writer) (int, func() error, func() error, error) {
		started.Store(true)
		return 101, proc.wait, proc.stop, nil
	})
	deps.RouteEntries = func() ([]tunproxy.RouteEntry, error) {
		if !started.Load() {
			return []tunproxy.RouteEntry{
				{InterfaceIndex: 1, Destination: netip.MustParsePrefix("0.0.0.0/0")},
				{InterfaceIndex: 1, Destination: netip.MustParsePrefix("::/0")},
			}, nil
		}
		return []tunproxy.RouteEntry{
			{InterfaceIndex: 7, Destination: netip.MustParsePrefix("0.0.0.0/1")},
			{InterfaceIndex: 7, Destination: netip.MustParsePrefix("128.0.0.0/1")},
		}, nil
	}
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateError })
	if st.ErrorCode != tunproxy.CodeTunSetupFailed {
		t.Fatalf("status = %+v, want tun_setup_failed (baseline IPv6 must be covered)", st)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	_ = client.Shutdown(shCtx)
	cancel()
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
}

func TestRunTunHelperWaitsForDelayedTunAdapter(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	proc := newHelperFakeProc()
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		return 101, proc.wait, proc.stop, nil
	})
	var snapCalls int32
	deps.SnapshotAdapters = func() (tunproxy.AdapterSnapshot, error) {
		// Baseline before mihomo starts: no TUN adapter. The TUN adapter appears
		// asynchronously only after a few verification polls.
		if atomic.AddInt32(&snapCalls, 1) < 5 {
			return tunproxy.AdapterSnapshot{{Index: 1, Name: "Ethernet"}}, nil
		}
		return tunproxy.AdapterSnapshot{{Index: 1, Name: "Ethernet"}, {Index: 7, Name: "Mihomo"}}, nil
	}
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateActive })
	if !st.TUNVerified || st.MihomoPID != 101 {
		t.Fatalf("status = %+v", st)
	}
	if got := atomic.LoadInt32(&snapCalls); got < 5 {
		t.Fatalf("snapshot polls = %d, want >= 5", got)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	if err := client.Shutdown(shCtx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	cancel()
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
}

func TestRunTunHelperWatchdogRestart(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	var calls int32
	var mu sync.Mutex
	var procs []*helperFakeProc
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		n := atomic.AddInt32(&calls, 1)
		if n == 2 || n == 3 {
			return 0, nil, nil, errors.New("crash on restart")
		}
		p := newHelperFakeProc()
		mu.Lock()
		procs = append(procs, p)
		mu.Unlock()
		return 100 + int(n), p.wait, p.stop, nil
	})
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool {
		return st.State == tunproxy.StateActive && st.MihomoPID == 101
	})
	mu.Lock()
	first := procs[0]
	mu.Unlock()
	first.kill() // unexpected mihomo exit
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool {
		return st.State == tunproxy.StateActive && st.MihomoPID == 104
	})
	if st.MihomoPID != 104 {
		t.Fatalf("status after restart = %+v", st)
	}
	if got := atomic.LoadInt32(&calls); got != 4 {
		t.Fatalf("start calls = %d, want 4", got)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	if err := client.Shutdown(shCtx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	cancel()
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
}

func TestRunTunHelperWatchdogExhausted(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	var calls int32
	var mu sync.Mutex
	var first *helperFakeProc
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		n := atomic.AddInt32(&calls, 1)
		if n > 1 {
			return 0, nil, nil, errors.New("crash on restart")
		}
		p := newHelperFakeProc()
		mu.Lock()
		first = p
		mu.Unlock()
		return 101, p.wait, p.stop, nil
	})
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateActive })
	mu.Lock()
	p := first
	mu.Unlock()
	p.kill()
	st := waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateError })
	if st.ErrorCode != tunproxy.CodeMihomoExited {
		t.Fatalf("status = %+v", st)
	}
	if got := atomic.LoadInt32(&calls); got != 4 {
		t.Fatalf("start calls = %d, want 4 (1 initial + 3 restarts)", got)
	}
	shCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	_ = client.Shutdown(shCtx)
	cancel()
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
}

func TestRunTunHelperParentExitCleansUp(t *testing.T) {
	ctrl := newFakeMihomoController(t)
	defer ctrl.Close()
	dir := t.TempDir()
	req := helperTestRequest(t, dir, ctrl.URL)
	statePath := filepath.Join(dir, "tun", "helper-state.json")
	proc := newHelperFakeProc()
	deps := baseHelperDeps(func(context.Context, string, string, string, io.Writer) (int, func() error, func() error, error) {
		return 101, proc.wait, proc.stop, nil
	})
	parentCh := make(chan struct{})
	deps.WaitParent = func(int) <-chan struct{} { return parentCh }
	ready := make(chan string, 1)
	done := make(chan int, 1)
	go func() { done <- runTunHelper(req, statePath, deps, ready) }()
	addr := <-ready
	client := tunproxy.NewControlClient("http://"+addr, req.Token)
	waitHelperStatus(t, client, func(st tunproxy.ControlStatus) bool { return st.State == tunproxy.StateActive })
	close(parentCh)
	if code := waitHelperExit(t, done); code != 0 {
		t.Fatalf("helper exit code = %d", code)
	}
	if _, err := os.Stat(statePath); !os.IsNotExist(err) {
		t.Fatalf("state file not removed after parent exit: %v", err)
	}
	if atomic.LoadInt32(&proc.stops) == 0 {
		t.Fatal("mihomo not stopped after parent exit")
	}
}
