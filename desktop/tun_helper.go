package desktop

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

// helperDeps are injectable for tests; every field has a production default.
type helperDeps struct {
	StartMihomo      func(ctx context.Context, bin, dataDir, configPath string, logw io.Writer) (pid int, wait func() error, stop func() error, err error)
	SnapshotAdapters func() (tunproxy.AdapterSnapshot, error)
	RouteEntries     func() ([]tunproxy.RouteEntry, error)
	WaitParent       func(pid int) <-chan struct{}
	Now              func() time.Time
	Backoff          []time.Duration
	PollInterval     time.Duration
	LogWriter        io.Writer
}

var errHelperStopped = errors.New("helper stopped")

func normalizeHelperDeps(deps helperDeps) helperDeps {
	if deps.StartMihomo == nil {
		deps.StartMihomo = defaultStartMihomo
	}
	if deps.SnapshotAdapters == nil {
		deps.SnapshotAdapters = tunproxy.SnapshotAdapters
	}
	if deps.RouteEntries == nil {
		deps.RouteEntries = tunproxy.SnapshotRoutes
	}
	if deps.WaitParent == nil {
		deps.WaitParent = waitParentExit
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if len(deps.Backoff) == 0 {
		deps.Backoff = []time.Duration{time.Second, 2 * time.Second, 4 * time.Second}
	}
	if deps.PollInterval <= 0 {
		deps.PollInterval = 100 * time.Millisecond
	}
	if deps.LogWriter == nil {
		deps.LogWriter = io.Discard
	}
	return deps
}

func defaultStartMihomo(ctx context.Context, bin, dataDir, configPath string, logw io.Writer) (int, func() error, func() error, error) {
	cmd := exec.CommandContext(ctx, bin, "-d", dataDir, "-f", configPath)
	cmd.Stdout = logw
	cmd.Stderr = logw
	hideHelperWindow(cmd)
	if err := cmd.Start(); err != nil {
		return 0, nil, nil, err
	}
	pid := cmd.Process.Pid
	wait := func() error { return cmd.Wait() }
	stop := func() error {
		if cmd.Process != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
	return pid, wait, stop, nil
}

// IsTunHelperCommand reports whether args select the elevated helper mode.
func IsTunHelperCommand(args []string) bool {
	return tunHelperRequestPath(args) != ""
}

func tunHelperRequestPath(args []string) string {
	for i := 0; i < len(args); i++ {
		if args[i] == "--tun-helper" && i+1 < len(args) {
			return args[i+1]
		}
		if v, ok := strings.CutPrefix(args[i], "--tun-helper="); ok && v != "" {
			return v
		}
	}
	return ""
}

func openHelperLog(path string) *os.File {
	if info, err := os.Stat(path); err == nil && info.Size() > 5<<20 {
		_ = os.Truncate(path, 0)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil
	}
	return f
}

// RunTunHelper is the elevated entrypoint (`--tun-helper <request.json>`).
func RunTunHelper(args []string) int {
	reqPath := tunHelperRequestPath(args)
	if reqPath == "" {
		log.Printf("[tun-helper] missing --tun-helper request path")
		return 1
	}
	var req tunproxy.HelperRequest
	if err := tunproxy.ReadPrivateJSON(reqPath, &req); err != nil {
		log.Printf("[tun-helper] read request: %v", err)
		return 1
	}
	_ = tunproxy.RemoveFile(reqPath)
	if strings.TrimSpace(req.DataDir) == "" || strings.TrimSpace(req.MihomoPath) == "" ||
		strings.TrimSpace(req.ConfigPath) == "" || strings.TrimSpace(req.Token) == "" {
		log.Printf("[tun-helper] incomplete request")
		return 1
	}
	tunDir := filepath.Join(req.DataDir, "tun")
	if err := os.MkdirAll(tunDir, 0o700); err != nil {
		log.Printf("[tun-helper] mkdir: %v", err)
		return 1
	}
	logFile := openHelperLog(filepath.Join(tunDir, "helper.log"))
	if logFile != nil {
		defer logFile.Close()
	}
	deps := defaultHelperDeps()
	if logFile != nil {
		deps.LogWriter = logFile
	}
	return runTunHelper(req, filepath.Join(tunDir, "helper-state.json"), deps, nil)
}

func defaultHelperDeps() helperDeps {
	return helperDeps{
		StartMihomo:      defaultStartMihomo,
		SnapshotAdapters: tunproxy.SnapshotAdapters,
		RouteEntries:     tunproxy.SnapshotRoutes,
		WaitParent:       waitParentExit,
		Now:              time.Now,
		Backoff:          []time.Duration{time.Second, 2 * time.Second, 4 * time.Second},
		PollInterval:     100 * time.Millisecond,
	}
}

type helperRuntimeState struct {
	mu        sync.Mutex
	statePath string
	now       func() time.Time
	state     tunproxy.HelperState
}

func (s *helperRuntimeState) publish(fn func(*tunproxy.HelperState)) {
	s.mu.Lock()
	if fn != nil {
		fn(&s.state)
	}
	now := s.now
	if now == nil {
		now = time.Now
	}
	s.state.UpdatedAt = now()
	snapshot := s.state
	path := s.statePath
	// Persist before releasing the lock so a Status() observer that sees the
	// new state can also rely on the state file already being updated.
	if path != "" {
		_ = tunproxy.WritePrivateJSON(path, snapshot)
	}
	s.mu.Unlock()
}

func (s *helperRuntimeState) controlStatus() tunproxy.ControlStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return tunproxy.ControlStatus{
		State:         s.state.State,
		ErrorCode:     s.state.ErrorCode,
		Error:         s.state.Error,
		DNSAddr:       s.state.DNSAddr,
		MihomoVersion: s.state.MihomoVersion,
		MihomoPID:     s.state.MihomoPID,
		HelperPID:     s.state.HelperPID,
		TUNVerified:   s.state.TUNVerified,
	}
}

func (s *helperRuntimeState) isActive() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state.State == tunproxy.StateActive
}

func (s *helperRuntimeState) remove() {
	s.mu.Lock()
	path := s.statePath
	s.mu.Unlock()
	if path != "" {
		_ = tunproxy.RemoveFile(path)
	}
}

type helperBackend struct {
	state            *helperRuntimeState
	controllerAddr   string
	controllerSecret string
	dataDir          string
	shutdown         func()
}

func (b *helperBackend) Status() tunproxy.ControlStatus { return b.state.controlStatus() }

func (b *helperBackend) Select(ctx context.Context, node string) error {
	if !b.state.isActive() {
		return errors.New("TUN not active")
	}
	return tunproxy.NewMihomoClient(b.controllerAddr, b.controllerSecret).SelectProxy(ctx, "CTFP-PROXY", node)
}

func (b *helperBackend) Sync(ctx context.Context, configPath string) error {
	root := filepath.Clean(filepath.Join(b.dataDir, "tun"))
	p := filepath.Clean(configPath)
	rel, err := filepath.Rel(root, p)
	if err != nil || filepath.IsAbs(rel) || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return errors.New("config path outside TUN data dir")
	}
	if !b.state.isActive() {
		return errors.New("TUN not active")
	}
	return tunproxy.NewMihomoClient(b.controllerAddr, b.controllerSecret).ReloadConfig(ctx, p)
}

func (b *helperBackend) Shutdown() { b.shutdown() }

func helperErrorCode(err error, fallback string) (string, string) {
	var te *tunproxy.Error
	if errors.As(err, &te) {
		return te.Code, te.Message
	}
	if fallback == "" {
		fallback = tunproxy.CodeTunSetupFailed
	}
	return fallback, err.Error()
}

func hasIPv6DefaultRoute(routes []tunproxy.RouteEntry) bool {
	for _, r := range routes {
		if !r.Destination.IsValid() || r.Destination.Bits() > 1 {
			continue
		}
		addr := r.Destination.Addr()
		if addr.Is6() && !addr.Is4In6() {
			return true
		}
	}
	return false
}

func waitMihomoActive(ctx context.Context, req tunproxy.HelperRequest, timeout time.Duration, pid int,
	before tunproxy.AdapterSnapshot, requireIPv6 bool, deps helperDeps, exitCh <-chan error, shutdownCh, parentCh <-chan struct{}) (string, error) {
	client := tunproxy.NewMihomoClient(req.ControllerAddr, req.ControllerSecret)
	client.HTTP = &http.Client{Timeout: 1500 * time.Millisecond}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	ticker := time.NewTicker(deps.PollInterval)
	defer ticker.Stop()
	var lastVerifyErr error
	for {
		select {
		case <-shutdownCh:
			return "", errHelperStopped
		case <-parentCh:
			return "", errHelperStopped
		case <-ctx.Done():
			return "", errHelperStopped
		case <-exitCh:
			return "", tunproxy.Errorf(tunproxy.CodeMihomoExited, "mihomo 在就绪前退出")
		case <-timer.C:
			if lastVerifyErr != nil {
				return "", lastVerifyErr
			}
			return "", tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 mihomo 控制端口就绪超时")
		case <-ticker.C:
			vctx, vcancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
			version, verr := client.Version(vctx)
			vcancel()
			if verr != nil {
				continue
			}
			// mihomo starts the controller/DNS before asynchronously creating
			// the TUN adapter and routes, so coverage must be re-checked until
			// it appears (or the startup deadline expires).
			after, aerr := deps.SnapshotAdapters()
			if aerr != nil {
				lastVerifyErr = tunproxy.Errorf(tunproxy.CodeTunSetupFailed, "读取网卡列表失败: %v", aerr)
				continue
			}
			routes, rerr := deps.RouteEntries()
			if rerr != nil {
				lastVerifyErr = tunproxy.Errorf(tunproxy.CodeTunSetupFailed, "读取路由表失败: %v", rerr)
				continue
			}
			if err := tunproxy.VerifyTunCoverage(before, after, routes, requireIPv6); err != nil {
				lastVerifyErr = err
				continue
			}
			_ = pid
			return version, nil
		}
	}
}

func runTunHelper(req tunproxy.HelperRequest, statePath string, deps helperDeps, ready chan<- string) int {
	deps = normalizeHelperDeps(deps)
	store := &helperRuntimeState{statePath: statePath, now: deps.Now}
	store.state = tunproxy.HelperState{
		Token: req.Token, HelperPID: os.Getpid(), DNSAddr: req.DNSListenAddr, State: tunproxy.StateEnabling,
	}

	shutdownCh := make(chan struct{})
	var shutdownOnce sync.Once
	signalShutdown := func() { shutdownOnce.Do(func() { close(shutdownCh) }) }
	backend := &helperBackend{
		state: store, controllerAddr: req.ControllerAddr, controllerSecret: req.ControllerSecret,
		dataDir: req.DataDir, shutdown: signalShutdown,
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		store.publish(func(st *tunproxy.HelperState) {
			st.State = tunproxy.StateError
			st.ErrorCode = tunproxy.CodeHelperFailed
			st.Error = err.Error()
		})
		store.remove()
		return 1
	}
	port := ln.Addr().(*net.TCPAddr).Port
	srv := &http.Server{Handler: tunproxy.NewControlHandler(req.Token, backend)}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	store.publish(func(st *tunproxy.HelperState) {
		st.Port = port
		st.State = tunproxy.StateEnabling
	})
	if ready != nil {
		ready <- ln.Addr().String()
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	parentCh := deps.WaitParent(req.ParentPID)

	var procMu sync.Mutex
	var curStop func() error

	startProc := func() (int, chan error, error) {
		tunDir := filepath.Join(req.DataDir, "tun")
		pid, waitFn, stopFn, err := deps.StartMihomo(ctx, req.MihomoPath, tunDir, req.ConfigPath, deps.LogWriter)
		if err != nil {
			return 0, nil, err
		}
		exitCh := make(chan error, 1)
		go func() { exitCh <- waitFn() }()
		procMu.Lock()
		curStop = stopFn
		procMu.Unlock()
		return pid, exitCh, nil
	}
	stopCurrent := func() {
		procMu.Lock()
		stop := curStop
		curStop = nil
		procMu.Unlock()
		if stop != nil {
			_ = stop()
		}
	}
	clearCurrent := func() {
		procMu.Lock()
		curStop = nil
		procMu.Unlock()
	}
	finish := func() int {
		stopCurrent()
		store.remove()
		return 0
	}
	waitStop := func() int {
		select {
		case <-shutdownCh:
		case <-parentCh:
		}
		return finish()
	}
	publishError := func(err error, fallback string) {
		code, msg := helperErrorCode(err, fallback)
		store.publish(func(st *tunproxy.HelperState) {
			st.State = tunproxy.StateError
			st.ErrorCode = code
			st.Error = msg
			st.TUNVerified = false
		})
	}
	publishActive := func(pid int, version string) {
		store.publish(func(st *tunproxy.HelperState) {
			st.State = tunproxy.StateActive
			st.MihomoPID = pid
			st.MihomoVersion = version
			st.TUNVerified = true
			st.ErrorCode = ""
			st.Error = ""
		})
	}

	timeout := time.Duration(req.StartupTimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	before, err := deps.SnapshotAdapters()
	if err != nil {
		publishError(tunproxy.Errorf(tunproxy.CodeTunSetupFailed, "读取网卡快照失败: %v", err), "")
		return waitStop()
	}
	beforeRoutes, rerr := deps.RouteEntries()
	if rerr != nil {
		publishError(tunproxy.Errorf(tunproxy.CodeTunSetupFailed, "读取路由表快照失败: %v", rerr), "")
		return waitStop()
	}
	requireIPv6 := hasIPv6DefaultRoute(beforeRoutes)
	pid, exitCh, err := startProc()
	if err != nil {
		publishError(tunproxy.Errorf(tunproxy.CodeMihomoExited, "启动 mihomo 失败: %v", err), "")
		return waitStop()
	}
	version, werr := waitMihomoActive(ctx, req, timeout, pid, before, requireIPv6, deps, exitCh, shutdownCh, parentCh)
	if werr != nil {
		if errors.Is(werr, errHelperStopped) {
			return finish()
		}
		stopCurrent()
		publishError(werr, "")
		return waitStop()
	}
	publishActive(pid, version)

	for {
		select {
		case <-shutdownCh:
			return finish()
		case <-parentCh:
			return finish()
		case <-exitCh:
			clearCurrent()
			var lastErr error
			var newPID int
			var newVersion string
			var newExit chan error
			restarted := false
			for _, delay := range deps.Backoff {
				t := time.NewTimer(delay)
				select {
				case <-shutdownCh:
					t.Stop()
					return finish()
				case <-parentCh:
					t.Stop()
					return finish()
				case <-t.C:
				}
				pid2, exit2, serr := startProc()
				if serr != nil {
					lastErr = serr
					continue
				}
				ver2, werr2 := waitMihomoActive(ctx, req, timeout, pid2, before, requireIPv6, deps, exit2, shutdownCh, parentCh)
				if werr2 == nil {
					newPID, newVersion, newExit = pid2, ver2, exit2
					restarted = true
					break
				}
				if errors.Is(werr2, errHelperStopped) {
					stopCurrent()
					return finish()
				}
				lastErr = werr2
				stopCurrent()
			}
			if !restarted {
				msg := "mihomo 异常退出，重启耗尽"
				if lastErr != nil {
					msg = msg + ": " + lastErr.Error()
				}
				publishError(tunproxy.Errorf(tunproxy.CodeMihomoExited, "%s", msg), "")
				return waitStop()
			}
			publishActive(newPID, newVersion)
			exitCh = newExit
		}
	}
}
