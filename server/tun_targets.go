package server

import (
	"context"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

type llmTargets struct {
	Hosts   []string
	Proxies []tunproxy.ProxyEndpoint
}

// buildLLMTargets extracts LLM exception hosts/proxies from profiles and env.
// Invalid base URLs are skipped (they cannot produce a rule).
func buildLLMTargets(profiles []*db.LLMProfile, envBaseURL, envProxy string) llmTargets {
	hosts := map[string]bool{}
	proxies := map[string]bool{}
	addBase := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		host, err := tunproxy.HostFromURL(raw)
		if err != nil {
			return
		}
		hosts[strings.ToLower(host)] = true
	}
	addProxy := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		proxies[raw] = true
	}
	for _, p := range profiles {
		if p == nil {
			continue
		}
		addBase(p.BaseURL)
		addProxy(p.Proxy)
	}
	addBase(envBaseURL)
	addProxy(envProxy)

	out := llmTargets{}
	for h := range hosts {
		out.Hosts = append(out.Hosts, h)
	}
	sort.Strings(out.Hosts)
	urls := make([]string, 0, len(proxies))
	for u := range proxies {
		urls = append(urls, u)
	}
	sort.Strings(urls)
	for _, u := range urls {
		out.Proxies = append(out.Proxies, tunproxy.ProxyEndpoint{URL: u})
	}
	return out
}

func (m *Manager) llmTargets(ctx context.Context) llmTargets {
	_ = ctx
	var profiles []*db.LLMProfile
	if m != nil && m.pg != nil {
		profiles, _ = m.pg.ListProfiles()
	}
	return buildLLMTargets(profiles, os.Getenv("CTF_PENTEST_LLM_BASE_URL"), os.Getenv("CTF_PENTEST_LLM_PROXY"))
}

func proxyHostPort(raw string) (string, int, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return "", 0, tunproxy.Errorf(tunproxy.CodeMihomoInvalid, "代理地址不合法")
	}
	var port int
	switch strings.ToLower(u.Scheme) {
	case "http":
		port = 80
	case "https":
		port = 443
	case "socks5":
		port = 1080
	default:
		return "", 0, tunproxy.Errorf(tunproxy.CodeMihomoInvalid, "不支持的代理协议: %s", u.Scheme)
	}
	if ps := u.Port(); ps != "" {
		n, err := strconv.Atoi(ps)
		if err != nil || n < 1 || n > 65535 {
			return "", 0, tunproxy.Errorf(tunproxy.CodeMihomoInvalid, "代理端口不合法")
		}
		port = n
	}
	return u.Hostname(), port, nil
}

func defaultResolveLocalProxyProcess(ctx context.Context, port int) (tunproxy.LocalProcess, error) {
	procs, err := tunproxy.ResolveLocalListenerProcesses(ctx, tunproxy.ExecRunner{}, []int{port})
	if err != nil {
		return tunproxy.LocalProcess{}, err
	}
	proc, ok := procs[port]
	if !ok || (strings.TrimSpace(proc.Name) == "" && strings.TrimSpace(proc.Path) == "") {
		return tunproxy.LocalProcess{}, tunproxy.Errorf(tunproxy.CodeLocalProxyProcessUnresolved, "本地代理端口 %d 未找到监听进程", port)
	}
	return proc, nil
}

func (m *Manager) resolveLocalProxyProcess(ctx context.Context, port int) (tunproxy.LocalProcess, error) {
	fn := m.tunResolveLocalProcess
	if fn == nil {
		fn = defaultResolveLocalProxyProcess
	}
	proc, err := fn(ctx, port)
	if err != nil {
		if tunproxy.CodeOf(err) != "" {
			return proc, err
		}
		return proc, tunproxy.Errorf(tunproxy.CodeLocalProxyProcessUnresolved, "解析本地代理端口 %d 进程失败: %v", port, err)
	}
	if strings.TrimSpace(proc.Name) == "" && strings.TrimSpace(proc.Path) == "" {
		return proc, tunproxy.Errorf(tunproxy.CodeLocalProxyProcessUnresolved, "本地代理端口 %d 未找到监听进程", port)
	}
	return proc, nil
}

// collectTunConfigInput snapshots the proxy pool, resolves loopback proxy
// processes and adds LLM exception targets.
func (m *Manager) collectTunConfigInput(ctx context.Context, info tunproxy.BinaryInfo, controllerAddr, dnsListenAddr string) (tunproxy.ConfigInput, error) {
	_ = info
	entries := m.proxyPoolEntries()
	activeID := m.proxyPoolActiveID()
	if len(entries) == 0 && strings.TrimSpace(m.GlobalProxy()) != "" {
		entries = []proxyPoolEntry{{
			ProxyPoolEntry: ProxyPoolEntry{ID: "proxy-legacy", Enabled: true, Health: "healthy"},
			RawURL:         strings.TrimSpace(m.GlobalProxy()),
		}}
		activeID = "proxy-legacy"
	}
	pool := make([]tunproxy.ProxyEndpoint, 0, len(entries))
	for _, e := range entries {
		raw := strings.TrimSpace(e.RawURL)
		if raw == "" {
			continue
		}
		host, port, err := proxyHostPort(raw)
		if err != nil {
			return tunproxy.ConfigInput{}, err
		}
		ep := tunproxy.ProxyEndpoint{ID: e.ID, URL: raw}
		if tunproxy.IsLoopbackHost(host) {
			proc, err := m.resolveLocalProxyProcess(ctx, port)
			if err != nil {
				return tunproxy.ConfigInput{}, err
			}
			ep.Process = &proc
		}
		pool = append(pool, ep)
	}
	targets := m.llmTargets(ctx)
	llmProxies := make([]tunproxy.ProxyEndpoint, 0, len(targets.Proxies))
	for _, ep := range targets.Proxies {
		host, port, err := proxyHostPort(ep.URL)
		if err != nil {
			continue
		}
		if tunproxy.IsLoopbackHost(host) {
			proc, err := m.resolveLocalProxyProcess(ctx, port)
			if err != nil {
				return tunproxy.ConfigInput{}, err
			}
			ep.Process = &proc
		}
		llmProxies = append(llmProxies, ep)
	}
	return tunproxy.ConfigInput{
		ControllerAddr: controllerAddr,
		DNSListenAddr:  dnsListenAddr,
		ProxyDNS:       append([]string(nil), tunproxy.DefaultProxyDNS...),
		DirectDNS:      append([]string(nil), tunproxy.DefaultDirectDNS...),
		Pool:           pool,
		ActiveID:       activeID,
		LLMHosts:       targets.Hosts,
		LLMProxies:     llmProxies,
		Stack:          "system",
	}, nil
}

func (tm *tunManager) markError(code, msg string) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if tm.status.State != tunproxy.StateActive && tm.status.State != tunproxy.StateEnabling {
		return
	}
	tm.status.State = tunproxy.StateError
	tm.status.ErrorCode = code
	tm.status.Error = maskSecrets(msg)
}

// syncTunActiveSelection tells mihomo's select group to switch to entryID.
func (m *Manager) syncTunActiveSelection(ctx context.Context, entryID string) error {
	if m == nil || m.tun == nil || !m.tunRequireProxy.Load() || strings.TrimSpace(entryID) == "" {
		return nil
	}
	tm := m.tun
	tm.mu.Lock()
	if tm.status.State != tunproxy.StateActive || tm.ctl == nil {
		tm.mu.Unlock()
		return nil
	}
	ctl := tm.ctl
	tm.mu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	sctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := ctl.Select(sctx, tunproxy.NodeName(entryID)); err != nil {
		te := tunproxy.Errorf(tunproxy.CodeMihomoSelectFailed, "切换 mihomo 节点失败: %v", err)
		tm.markError(te.Code, te.Message)
		return te
	}
	return nil
}

func (m *Manager) tunOnActiveChanged(entryID string) {
	if m == nil || m.tun == nil || !m.tunRequireProxy.Load() {
		return
	}
	if err := m.syncTunActiveSelection(context.Background(), entryID); err != nil {
		log.Printf("[tun] %v", err)
	}
}

// syncTunConfig rebuilds the mihomo config from current pool/LLM state and
// reloads it through the helper, then re-selects the active node.
func (m *Manager) syncTunConfig(ctx context.Context) error {
	if m == nil || m.tun == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	tm := m.tun
	tm.mu.Lock()
	if tm.status.State != tunproxy.StateActive || tm.ctl == nil {
		tm.mu.Unlock()
		return nil
	}
	ctl := tm.ctl
	info := tm.info
	controllerAddr := tm.controllerAddr
	dnsListenAddr := tm.dnsListenAddr
	secret := tm.controllerSecret
	tm.mu.Unlock()

	input, err := tm.rt.BuildInput(ctx, info, controllerAddr, dnsListenAddr)
	if err != nil {
		te := tunAsError(err)
		if tunproxy.CodeOf(err) == "" || te.Code == tunproxy.CodeHelperFailed {
			te = tunproxy.Errorf(tunproxy.CodeMihomoReloadFailed, "重建 mihomo 配置失败: %v", err)
		}
		tm.markError(te.Code, te.Message)
		return te
	}
	input.ControllerAddr = controllerAddr
	input.DNSListenAddr = dnsListenAddr
	input.Secret = secret
	cfg, summary, err := tunproxy.RenderConfig(input)
	if err != nil {
		te := tunAsError(err)
		tm.markError(te.Code, te.Message)
		return te
	}
	cfgPath := filepath.Join(m.tunDataDir(), "config.yaml")
	if err := tunproxy.WriteConfig(cfgPath, cfg); err != nil {
		te := tunproxy.Errorf(tunproxy.CodeMihomoReloadFailed, "写入 mihomo 配置失败: %v", err)
		tm.markError(te.Code, te.Message)
		return te
	}
	sctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	err = ctl.Sync(sctx, cfgPath)
	cancel()
	if err != nil {
		te := tunproxy.Errorf(tunproxy.CodeMihomoReloadFailed, "重载 mihomo 配置失败: %v", err)
		tm.markError(te.Code, te.Message)
		return te
	}
	if active := strings.TrimSpace(input.ActiveID); active != "" {
		selCtx, selCancel := context.WithTimeout(ctx, 5*time.Second)
		err = ctl.Select(selCtx, tunproxy.NodeName(active))
		selCancel()
		if err != nil {
			te := tunproxy.Errorf(tunproxy.CodeMihomoSelectFailed, "切换 mihomo 节点失败: %v", err)
			tm.markError(te.Code, te.Message)
			return te
		}
	}
	tm.mu.Lock()
	if tm.status.State == tunproxy.StateActive {
		tm.status.RulesSummary = summary
		tm.status.UpstreamProxy = maskSecrets(m.GlobalProxy())
	}
	tm.mu.Unlock()
	return nil
}

func (m *Manager) syncTunConfigIfActive(ctx context.Context) {
	if m == nil || m.tun == nil || !m.TunRequiresProxy() {
		return
	}
	if err := m.syncTunConfig(ctx); err != nil {
		log.Printf("[tun] sync config: %v", err)
	}
}

// tunUnifiedProxyAddr is the single egress used by platform features while
// TUN is on (local forwarder, falling back to the global proxy).
func (m *Manager) tunUnifiedProxyAddr() string {
	if m == nil {
		return ""
	}
	if p := strings.TrimSpace(m.ForwardProxyAddr()); p != "" {
		return p
	}
	return strings.TrimSpace(m.GlobalProxy())
}

// featureProxy ignores explicit per-feature proxy overrides while TUN owns egress.
func (s *Server) featureProxy(proxy string) string {
	if s != nil && s.m != nil && s.m.TunRequiresProxy() {
		return ""
	}
	return proxy
}

func (s *Server) effectiveUpdateProxy(proxy string) string {
	if s != nil && s.m != nil && s.m.TunRequiresProxy() {
		return s.m.tunUnifiedProxyAddr()
	}
	return proxy
}
