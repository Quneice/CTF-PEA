package server

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

// defaultTunRuntime is the production tunRuntime: real discovery, UAC launch,
// helper state/control polling and stale cleanup. Fields are injectable for tests.
type defaultTunRuntime struct {
	m              *Manager
	supportedFn    func() bool
	exePath        func() (string, error)
	launch         func(exe string, args []string) error
	discoverFn     func(ctx context.Context, settingPath, exeDir string) (tunproxy.BinaryInfo, error)
	now            func() time.Time
	pollInterval   time.Duration
	cleanupTimeout time.Duration
}

func newDefaultTunRuntime(m *Manager) tunRuntime {
	return &defaultTunRuntime{
		m:              m,
		supportedFn:    func() bool { return runtime.GOOS == "windows" },
		exePath:        os.Executable,
		launch:         tunproxy.LaunchElevated,
		now:            time.Now,
		pollInterval:   100 * time.Millisecond,
		cleanupTimeout: 5 * time.Second,
	}
}

func (r *defaultTunRuntime) Supported() bool {
	if r.supportedFn != nil {
		return r.supportedFn()
	}
	return runtime.GOOS == "windows"
}

func (r *defaultTunRuntime) Discover(ctx context.Context, settingPath string) (tunproxy.BinaryInfo, error) {
	if r.discoverFn != nil {
		exe := ""
		if r.exePath != nil {
			if p, err := r.exePath(); err == nil {
				exe = filepath.Dir(p)
			}
		}
		return r.discoverFn(ctx, settingPath, exe)
	}
	exeFn := r.exePath
	if exeFn == nil {
		exeFn = os.Executable
	}
	exe, err := exeFn()
	if err != nil {
		return tunproxy.BinaryInfo{}, tunproxy.Errorf(tunproxy.CodeHelperFailed, "获取应用程序路径失败: %v", err)
	}
	return tunproxy.Discover(ctx, settingPath, filepath.Dir(exe), tunproxy.DefaultDiscoverDeps)
}

func (r *defaultTunRuntime) BuildInput(ctx context.Context, info tunproxy.BinaryInfo, controllerAddr, dnsListenAddr string) (tunproxy.ConfigInput, error) {
	if r.m == nil {
		return tunproxy.ConfigInput{}, tunproxy.Errorf(tunproxy.CodeHelperFailed, "manager unavailable")
	}
	return r.m.collectTunConfigInput(ctx, info, controllerAddr, dnsListenAddr)
}

func (r *defaultTunRuntime) Start(ctx context.Context, req tunproxy.HelperRequest) (tunproxy.Control, error) {
	exeFn := r.exePath
	if exeFn == nil {
		exeFn = os.Executable
	}
	exe, err := exeFn()
	if err != nil {
		return nil, tunproxy.Errorf(tunproxy.CodeHelperFailed, "获取 helper 可执行文件失败: %v", err)
	}
	reqPath := filepath.Join(req.DataDir, "tun", "helper-request.json")
	if err := tunproxy.WritePrivateJSON(reqPath, req); err != nil {
		return nil, tunproxy.Errorf(tunproxy.CodeHelperFailed, "写入 helper 请求失败: %v", err)
	}
	launch := r.launch
	if launch == nil {
		launch = tunproxy.LaunchElevated
	}
	if err := launch(exe, []string{"--tun-helper", reqPath}); err != nil {
		return nil, tunAsError(err)
	}
	poll := r.pollInterval
	if poll <= 0 {
		poll = 100 * time.Millisecond
	}
	statePath := filepath.Join(req.DataDir, "tun", "helper-state.json")

	var hs tunproxy.HelperState
	stateDeadline := time.Now().Add(10 * time.Second)
	for {
		if err := tunproxy.ReadPrivateJSON(statePath, &hs); err == nil && hs.Port > 0 && hs.Token != "" {
			break
		}
		if ctx.Err() != nil {
			return nil, tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 TUN helper 授权/启动超时")
		}
		if time.Now().After(stateDeadline) {
			return nil, tunproxy.Errorf(tunproxy.CodeHelperFailed, "等待 TUN helper 状态文件超时")
		}
		select {
		case <-ctx.Done():
			return nil, tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 TUN helper 授权/启动超时")
		case <-time.After(poll):
		}
	}

	ctl := tunproxy.NewControlClient("http://127.0.0.1:"+strconv.Itoa(hs.Port), hs.Token)
	for {
		sctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		st, serr := ctl.Status(sctx)
		cancel()
		if serr == nil {
			switch st.State {
			case tunproxy.StateActive:
				return ctl, nil
			case tunproxy.StateError:
				code := st.ErrorCode
				if code == "" {
					code = tunproxy.CodeHelperFailed
				}
				return nil, tunproxy.Errorf(code, "%s", st.Error)
			}
		}
		if ctx.Err() != nil {
			return nil, tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 TUN helper 就绪超时")
		}
		select {
		case <-ctx.Done():
			return nil, tunproxy.Errorf(tunproxy.CodeStartupTimeout, "等待 TUN helper 就绪超时")
		case <-time.After(poll):
		}
	}
}

func (r *defaultTunRuntime) Shutdown(ctx context.Context, c tunproxy.Control) error {
	if c == nil {
		return nil
	}
	if err := c.Shutdown(ctx); err != nil {
		return err
	}
	if r.m == nil || strings.TrimSpace(r.m.dir) == "" {
		return nil
	}
	statePath := filepath.Join(r.m.tunDataDir(), "helper-state.json")
	poll := r.pollInterval
	if poll <= 0 {
		poll = 100 * time.Millisecond
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(statePath); os.IsNotExist(err) {
			return nil
		}
		sctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		_, serr := c.Status(sctx)
		cancel()
		if serr != nil {
			_ = tunproxy.RemoveFile(statePath)
			return nil
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return tunproxy.Errorf(tunproxy.CodeHelperFailed, "TUN helper 未在超时内退出")
		}
		select {
		case <-ctx.Done():
			return tunproxy.Errorf(tunproxy.CodeHelperFailed, "TUN helper 未在超时内退出")
		case <-time.After(poll):
		}
	}
}

func (r *defaultTunRuntime) CleanupStale(ctx context.Context) error {
	if r.m == nil || strings.TrimSpace(r.m.dir) == "" {
		return nil
	}
	statePath := filepath.Join(r.m.tunDataDir(), "helper-state.json")
	reqPath := filepath.Join(r.m.tunDataDir(), "helper-request.json")
	var hs tunproxy.HelperState
	if err := tunproxy.ReadPrivateJSON(statePath, &hs); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		_ = tunproxy.RemoveFile(statePath)
		_ = tunproxy.RemoveFile(reqPath)
		return nil
	}
	if hs.Port <= 0 || strings.TrimSpace(hs.Token) == "" {
		// A helper that failed before binding its control port leaves a
		// Port=0 debris file; it cannot be alive, so clean it instead of
		// permanently blocking enable.
		_ = tunproxy.RemoveFile(statePath)
		_ = tunproxy.RemoveFile(reqPath)
		return nil
	}
	ctl := tunproxy.NewControlClient("http://127.0.0.1:"+strconv.Itoa(hs.Port), hs.Token)
	sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	_ = ctl.Shutdown(sctx)
	cancel()
	timeout := r.cleanupTimeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	poll := r.pollInterval
	if poll <= 0 {
		poll = 100 * time.Millisecond
	}
	deadline := time.Now().Add(timeout)
	for {
		if _, err := os.Stat(statePath); os.IsNotExist(err) {
			_ = tunproxy.RemoveFile(reqPath)
			return nil
		}
		sctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		_, serr := ctl.Status(sctx)
		cancel()
		if serr != nil {
			_ = tunproxy.RemoveFile(statePath)
			_ = tunproxy.RemoveFile(reqPath)
			return nil
		}
		if time.Now().After(deadline) {
			return tunproxy.Errorf(tunproxy.CodeStaleTunHelper, "检测到残留 TUN helper（端口 %d），请关闭残留进程或重启应用", hs.Port)
		}
		select {
		case <-ctx.Done():
			return tunproxy.Errorf(tunproxy.CodeStaleTunHelper, "清理残留 TUN helper 超时")
		case <-time.After(poll):
		}
	}
}
