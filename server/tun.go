package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

const (
	settingTunMihomoPath = "tun_mihomo_path"
	tunDefaultStartup    = 20 * time.Second
)

// ErrTunActiveRequiresProxy is returned by every code path that would clear
// GlobalProxy while TUN is desired/active.
var ErrTunActiveRequiresProxy = errors.New("TUN 透明代理开启中，不能清空全局代理；请先关闭 TUN")

// tunRuntime abstracts platform discovery/launch/cleanup so server tests never
// touch UAC, mihomo or a real TUN device.
type tunRuntime interface {
	Supported() bool
	Discover(ctx context.Context, settingPath string) (tunproxy.BinaryInfo, error)
	BuildInput(ctx context.Context, info tunproxy.BinaryInfo, controllerAddr, dnsListenAddr string) (tunproxy.ConfigInput, error)
	Start(ctx context.Context, req tunproxy.HelperRequest) (tunproxy.Control, error)
	Shutdown(ctx context.Context, c tunproxy.Control) error
	CleanupStale(ctx context.Context) error
}

type tunManager struct {
	m  *Manager
	rt tunRuntime

	mu               sync.Mutex
	status           tunproxy.Status
	desired          bool
	staleBlocked     bool
	ctl              tunproxy.Control
	info             tunproxy.BinaryInfo
	controllerAddr   string
	dnsListenAddr    string
	controllerSecret string

	now            func() time.Time
	tokenFn        func() (string, error)
	pickAddr       func() string
	startupTimeout time.Duration
	pollInterval   time.Duration
	monitorCancel  context.CancelFunc
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func pickFreeLoopbackAddr() string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "127.0.0.1:0"
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	return addr
}

func newTunManager(m *Manager, rt tunRuntime) *tunManager {
	tm := &tunManager{
		m:              m,
		rt:             rt,
		now:            time.Now,
		tokenFn:        func() (string, error) { return randomHex(32) },
		pickAddr:       pickFreeLoopbackAddr,
		startupTimeout: tunDefaultStartup,
		pollInterval:   2 * time.Second,
	}
	supported := rt != nil && rt.Supported()
	tm.status = tunproxy.Status{Supported: supported, State: tunproxy.StateDisabled}
	return tm
}

// TunRequiresProxy reports whether clearing GlobalProxy must be refused.
func (m *Manager) TunRequiresProxy() bool {
	return m != nil && m.tunRequireProxy.Load()
}

// forwardDirectAllowed is the single source of truth for whether the local
// forwarder may dial targets directly when no upstream proxy is configured.
func (m *Manager) forwardDirectAllowed() bool {
	return strings.TrimSpace(m.GlobalProxy()) == "" && !m.tunRequireProxy.Load()
}

func (m *Manager) tunDataDir() string {
	return filepath.Join(m.dir, "tun")
}

// TunDNSStatePath is the non-secret state file the sidecar reads to discover
// mihomo's local DNS listener while TUN is active.
func (m *Manager) TunDNSStatePath() string {
	return filepath.Join(m.tunDataDir(), "dns-state.json")
}

type tunDNSState struct {
	Active  bool   `json:"active"`
	DNSAddr string `json:"dns_addr"`
}

func (m *Manager) writeTunDNSState(active bool, dnsAddr string) {
	if m == nil || strings.TrimSpace(m.dir) == "" {
		return
	}
	_ = tunproxy.WritePrivateJSON(m.TunDNSStatePath(), tunDNSState{Active: active, DNSAddr: strings.TrimSpace(dnsAddr)})
}

func (m *Manager) tunConfiguredPath() string {
	if m == nil || m.pg == nil {
		return ""
	}
	v, _, _ := m.pg.GetSetting(settingTunMihomoPath)
	return strings.TrimSpace(v)
}

func (m *Manager) withTunConfiguredPath(st tunproxy.Status) tunproxy.Status {
	st.MihomoConfiguredPath = m.tunConfiguredPath()
	return st
}

// TunStatus returns a copy of the current TUN status.
func (m *Manager) TunStatus() tunproxy.Status {
	if m == nil || m.tun == nil {
		return tunproxy.Status{State: tunproxy.StateDisabled}
	}
	m.tun.mu.Lock()
	st := m.tun.status
	m.tun.mu.Unlock()
	return m.withTunConfiguredPath(st)
}

// SetTunMihomoPath persists the optional configured mihomo path.
func (m *Manager) SetTunMihomoPath(path string) error {
	if m == nil || m.pg == nil {
		return errors.New("settings store unavailable")
	}
	return m.pg.SetSetting(settingTunMihomoPath, strings.TrimSpace(path))
}

func tunAsError(err error) *tunproxy.Error {
	if err == nil {
		return nil
	}
	var te *tunproxy.Error
	if errors.As(err, &te) {
		return te
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return tunproxy.Errorf(tunproxy.CodeStartupTimeout, "TUN helper 启动超时: %v", err)
	}
	return tunproxy.Errorf(tunproxy.CodeHelperFailed, "%v", err)
}

func (tm *tunManager) fail(err error) (tunproxy.Status, error) {
	te := tunAsError(err)
	tm.mu.Lock()
	tm.stopMonitorLocked()
	tm.desired = false
	tm.ctl = nil
	tm.status.Supported = tm.rt != nil && tm.rt.Supported()
	tm.status.Enabled = false
	tm.status.State = tunproxy.StateDisabled
	tm.status.ErrorCode = te.Code
	tm.status.Error = maskSecrets(te.Message)
	tm.mu.Unlock()
	tm.m.tunRequireProxy.Store(false)
	tm.m.writeTunDNSState(false, "")
	return tm.m.TunStatus(), te
}

// EnableTun validates prerequisites, renders config and launches the helper.
func (m *Manager) EnableTun(ctx context.Context) (tunproxy.Status, error) {
	if m == nil || m.tun == nil {
		return tunproxy.Status{}, tunproxy.Errorf(tunproxy.CodeHelperFailed, "TUN 未初始化")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	tm := m.tun
	tm.mu.Lock()
	if tm.staleBlocked {
		tm.mu.Unlock()
		return m.TunStatus(), tunproxy.Errorf(tunproxy.CodeStaleTunHelper, "检测到残留 TUN helper，请先清理或重启应用")
	}
	switch tm.status.State {
	case tunproxy.StateActive:
		st := m.withTunConfiguredPath(tm.status)
		tm.mu.Unlock()
		return st, nil
	case tunproxy.StateEnabling:
		tm.mu.Unlock()
		return m.TunStatus(), tunproxy.Errorf(tunproxy.CodeTunErrorRequiresDisable, "TUN 正在启动或等待授权，请稍候")
	case tunproxy.StateError:
		if tm.desired {
			tm.mu.Unlock()
			return m.TunStatus(), tunproxy.Errorf(tunproxy.CodeTunErrorRequiresDisable, "TUN 处于错误状态，请先关闭后再开启")
		}
	}
	if tm.rt == nil || !tm.rt.Supported() {
		tm.mu.Unlock()
		return tm.fail(tunproxy.Errorf(tunproxy.CodeUnsupportedPlatform, "TUN 透明代理仅支持 Windows 桌面端"))
	}
	if strings.TrimSpace(m.GlobalProxy()) == "" {
		tm.mu.Unlock()
		return tm.fail(tunproxy.Errorf(tunproxy.CodeNoUpstreamProxy, "未配置全局代理，无法开启 TUN"))
	}
	tm.status = tunproxy.Status{Supported: true, State: tunproxy.StateEnabling}
	tm.desired = true
	m.tunRequireProxy.Store(true)
	tm.mu.Unlock()

	if err := tm.rt.CleanupStale(ctx); err != nil {
		return tm.fail(err)
	}
	settingPath := m.tunConfiguredPath()
	info, err := tm.rt.Discover(ctx, settingPath)
	if err != nil {
		return tm.fail(err)
	}
	controllerAddr := tm.pickAddr()
	dnsAddr := tm.pickAddr()
	for i := 0; dnsAddr == controllerAddr && i < 8; i++ {
		dnsAddr = tm.pickAddr()
	}
	input, err := tm.rt.BuildInput(ctx, info, controllerAddr, dnsAddr)
	if err != nil {
		return tm.fail(err)
	}
	input.ControllerAddr = controllerAddr
	input.DNSListenAddr = dnsAddr
	secret, err := randomHex(32)
	if err != nil {
		return tm.fail(tunproxy.Errorf(tunproxy.CodeHelperFailed, "生成控制密钥失败: %v", err))
	}
	input.Secret = secret
	cfg, summary, err := tunproxy.RenderConfig(input)
	if err != nil {
		return tm.fail(err)
	}
	dataDir := m.tunDataDir()
	cfgPath := filepath.Join(dataDir, "config.yaml")
	if err := tunproxy.WriteConfig(cfgPath, cfg); err != nil {
		return tm.fail(tunproxy.Errorf(tunproxy.CodeHelperFailed, "写入 mihomo 配置失败: %v", err))
	}
	token, err := tm.tokenFn()
	if err != nil {
		return tm.fail(tunproxy.Errorf(tunproxy.CodeHelperFailed, "生成 helper token 失败: %v", err))
	}
	maxWait := tm.startupTimeout
	if maxWait <= 0 {
		maxWait = tunDefaultStartup
	}
	req := tunproxy.HelperRequest{
		MihomoPath:            info.MihomoPath,
		ConfigPath:            cfgPath,
		DataDir:               m.dir,
		Token:                 token,
		ControllerAddr:        controllerAddr,
		ControllerSecret:      secret,
		DNSListenAddr:         dnsAddr,
		ParentPID:             os.Getpid(),
		StartupTimeoutSeconds: int(maxWait / time.Second),
	}
	reqPath := filepath.Join(dataDir, "helper-request.json")
	if err := tunproxy.WritePrivateJSON(reqPath, req); err != nil {
		return tm.fail(tunproxy.Errorf(tunproxy.CodeHelperFailed, "写入 helper 请求失败: %v", err))
	}
	startCtx, cancel := context.WithTimeout(ctx, maxWait)
	ctl, err := tm.rt.Start(startCtx, req)
	cancel()
	if err != nil {
		if ctl != nil {
			_ = tm.rt.Shutdown(context.Background(), ctl)
		}
		_ = tunproxy.RemoveFile(reqPath)
		// Sweep a helper that may have arrived after the UAC/start timeout so
		// no unmanaged TUN is left behind while the UI reports disabled.
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		cerr := tm.rt.CleanupStale(cleanCtx)
		cleanCancel()
		if tunproxy.CodeOf(cerr) == tunproxy.CodeStaleTunHelper {
			return tm.fail(cerr)
		}
		return tm.fail(err)
	}

	st := tunproxy.Status{
		Supported:     true,
		Enabled:       true,
		State:         tunproxy.StateActive,
		MihomoPath:    info.MihomoPath,
		MihomoVersion: info.MihomoVersion,
		WintunOK:      true,
		DNSAddr:       dnsAddr,
		UpstreamProxy: maskSecrets(m.GlobalProxy()),
		RulesSummary:  summary,
		Since:         tm.now(),
	}
	if ctl != nil {
		sctx, scancel := context.WithTimeout(context.Background(), 3*time.Second)
		cs, cerr := ctl.Status(sctx)
		scancel()
		if cerr == nil {
			if cs.State == tunproxy.StateError {
				code := cs.ErrorCode
				if code == "" {
					code = tunproxy.CodeHelperFailed
				}
				_ = tm.rt.Shutdown(context.Background(), ctl)
				_ = tunproxy.RemoveFile(reqPath)
				return tm.fail(tunproxy.Errorf(code, "%s", cs.Error))
			}
			if cs.DNSAddr != "" {
				st.DNSAddr = cs.DNSAddr
			}
			if cs.MihomoVersion != "" {
				st.MihomoVersion = cs.MihomoVersion
			}
			if cs.MihomoPID != 0 {
				st.MihomoPID = cs.MihomoPID
			}
			if cs.HelperPID != 0 {
				st.HelperPID = cs.HelperPID
			}
		}
	}
	tm.mu.Lock()
	tm.ctl = ctl
	tm.info = info
	tm.controllerAddr = controllerAddr
	tm.dnsListenAddr = dnsAddr
	tm.controllerSecret = secret
	tm.status = st
	tm.desired = true
	tm.mu.Unlock()
	if ctl != nil {
		tm.startMonitor(ctl)
	}
	m.writeTunDNSState(true, st.DNSAddr)
	m.invalidateEgressCache()
	return m.TunStatus(), nil
}

func (tm *tunManager) stopMonitorLocked() {
	if tm.monitorCancel != nil {
		tm.monitorCancel()
		tm.monitorCancel = nil
	}
}

func (tm *tunManager) startMonitor(ctl tunproxy.Control) {
	tm.mu.Lock()
	tm.stopMonitorLocked()
	ctx, cancel := context.WithCancel(context.Background())
	tm.monitorCancel = cancel
	interval := tm.pollInterval
	tm.mu.Unlock()
	if interval <= 0 {
		interval = 2 * time.Second
	}
	go tm.monitorLoop(ctx, ctl, interval)
}

// monitorLoop mirrors helper-side state transitions (mihomo exit/unreachable)
// into the status API so the UI never shows a stale "active" after TUN died.
func (tm *tunManager) monitorLoop(ctx context.Context, ctl tunproxy.Control, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	fails := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		sctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		st, err := ctl.Status(sctx)
		cancel()
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			fails++
			if fails < 3 {
				continue
			}
			deactivateDNS := false
			tm.mu.Lock()
			if tm.desired && tm.ctl == ctl && (tm.status.State == tunproxy.StateActive || tm.status.State == tunproxy.StateEnabling) {
				tm.status.State = tunproxy.StateError
				tm.status.ErrorCode = tunproxy.CodeHelperFailed
				tm.status.Error = "TUN helper 不可达"
				deactivateDNS = true
			}
			tm.mu.Unlock()
			if deactivateDNS {
				tm.m.writeTunDNSState(false, "")
			}
			continue
		}
		fails = 0
		deactivateDNS := false
		reactivateDNS := false
		dnsAddr := ""
		tm.mu.Lock()
		if !tm.desired || tm.ctl != ctl {
			tm.mu.Unlock()
			return
		}
		switch st.State {
		case tunproxy.StateError:
			code := st.ErrorCode
			if code == "" {
				code = tunproxy.CodeHelperFailed
			}
			if tm.status.State != tunproxy.StateError || tm.status.ErrorCode != code || tm.status.Error != maskSecrets(st.Error) {
				tm.status.State = tunproxy.StateError
				tm.status.ErrorCode = code
				tm.status.Error = maskSecrets(st.Error)
				if st.MihomoPID != 0 {
					tm.status.MihomoPID = st.MihomoPID
				}
				deactivateDNS = true
			}
		case tunproxy.StateActive:
			if tm.status.State == tunproxy.StateError && (tm.status.ErrorCode == tunproxy.CodeMihomoExited || tm.status.ErrorCode == tunproxy.CodeHelperFailed) {
				tm.status.State = tunproxy.StateActive
				tm.status.ErrorCode = ""
				tm.status.Error = ""
				if st.MihomoPID != 0 {
					tm.status.MihomoPID = st.MihomoPID
				}
				if st.MihomoVersion != "" {
					tm.status.MihomoVersion = st.MihomoVersion
				}
				dnsAddr = tm.status.DNSAddr
				reactivateDNS = true
			}
		}
		tm.mu.Unlock()
		if deactivateDNS {
			tm.m.writeTunDNSState(false, "")
		}
		if reactivateDNS {
			tm.m.writeTunDNSState(true, dnsAddr)
		}
	}
}

// DisableTun stops the helper (if any) and resets state; idempotent.
// CleanupStaleOnStartup stops any leftover elevated helper from a prior run.
// Failure blocks enabling until the user restarts or cleans up.
func (tm *tunManager) CleanupStaleOnStartup(ctx context.Context) {
	if tm == nil || tm.rt == nil {
		return
	}
	if err := tm.rt.CleanupStale(ctx); err != nil {
		te := tunAsError(err)
		tm.mu.Lock()
		tm.status.Supported = tm.rt.Supported()
		tm.status.State = tunproxy.StateError
		tm.status.Enabled = false
		tm.status.ErrorCode = te.Code
		tm.status.Error = maskSecrets(te.Message)
		tm.desired = false
		tm.staleBlocked = true
		tm.mu.Unlock()
	}
}

func (m *Manager) DisableTun(ctx context.Context) error {
	if m == nil || m.tun == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	tm := m.tun
	tm.mu.Lock()
	tm.stopMonitorLocked()
	ctl := tm.ctl
	supported := tm.rt != nil && tm.rt.Supported()
	tm.ctl = nil
	tm.desired = false
	tm.staleBlocked = false
	tm.status = tunproxy.Status{Supported: supported, State: tunproxy.StateDisabled}
	tm.mu.Unlock()
	m.tunRequireProxy.Store(false)
	m.writeTunDNSState(false, "")
	_ = tunproxy.RemoveFile(filepath.Join(m.tunDataDir(), "helper-request.json"))
	var err error
	if ctl != nil {
		sctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err = tm.rt.Shutdown(sctx, ctl)
		cancel()
	}
	m.invalidateEgressCache()
	if err != nil {
		return tunproxy.Errorf(tunproxy.CodeHelperFailed, "关闭 TUN helper 失败: %v", err)
	}
	return nil
}

func writeTunErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{
		"error":      msg,
		"code":       code,
		"error_code": code,
	})
}

func tunHTTPStatus(code string) int {
	switch code {
	case tunproxy.CodeUnsupportedPlatform:
		return http.StatusNotImplemented
	case tunproxy.CodeNoUpstreamProxy, tunproxy.CodeLocalProxyProcessUnresolved,
		tunproxy.CodeStaleTunHelper, tunproxy.CodeElevationCancelled,
		tunproxy.CodeTunActiveRequiresProxy, tunproxy.CodeTunErrorRequiresDisable:
		return http.StatusConflict
	case tunproxy.CodeMihomoMissing, tunproxy.CodeWintunMissing, tunproxy.CodeMihomoInvalid:
		return http.StatusPreconditionFailed
	case tunproxy.CodeHelperFailed, tunproxy.CodeStartupTimeout, tunproxy.CodeTunSetupFailed,
		tunproxy.CodeMihomoExited, tunproxy.CodeMihomoReloadFailed, tunproxy.CodeMihomoSelectFailed:
		return http.StatusBadGateway
	default:
		return http.StatusInternalServerError
	}
}

func writeProxyMutationErr(w http.ResponseWriter, err error, fallback int) {
	if errors.Is(err, ErrTunActiveRequiresProxy) {
		writeTunErr(w, http.StatusConflict, tunproxy.CodeTunActiveRequiresProxy, err.Error())
		return
	}
	writeErr(w, fallback, maskSecrets(err.Error()))
}

func (s *Server) getTunStatus(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "manager unavailable")
		return
	}
	writeJSON(w, http.StatusOK, s.m.TunStatus())
}

func (s *Server) enableTun(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "manager unavailable")
		return
	}
	st, err := s.m.EnableTun(r.Context())
	if err != nil {
		te := tunAsError(err)
		writeTunErr(w, tunHTTPStatus(te.Code), te.Code, te.Message)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) disableTun(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "manager unavailable")
		return
	}
	if err := s.m.DisableTun(r.Context()); err != nil {
		te := tunAsError(err)
		writeTunErr(w, tunHTTPStatus(te.Code), te.Code, te.Message)
		return
	}
	writeJSON(w, http.StatusOK, s.m.TunStatus())
}

func (s *Server) putTunSettings(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "manager unavailable")
		return
	}
	var req struct {
		MihomoPath *string `json:"mihomo_path"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	path := ""
	if req.MihomoPath != nil {
		path = strings.TrimSpace(*req.MihomoPath)
	}
	if err := s.m.SetTunMihomoPath(path); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.m.TunStatus())
}

func (m *Manager) restoreProxyPoolLocked(entries []proxyPoolEntry, active string) {
	if m.proxyPool == nil {
		return
	}
	m.proxyPool.entries = entries
	m.proxyPool.active = active
	m.proxyPoolConfigured.Store(len(entries) > 0)
	_ = m.persistProxyPoolLocked()
}

func (m *Manager) restoreProxyPool(entries []proxyPoolEntry, active string) {
	if m == nil || m.proxyPool == nil {
		return
	}
	m.proxyPool.mu.Lock()
	m.restoreProxyPoolLocked(entries, active)
	m.proxyPool.mu.Unlock()
}
