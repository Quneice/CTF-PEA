// capture_forward.go —— agent Bash 专用、捕获状态感知的本地转发器。
//
// Bash 子进程的环境变量在 run/命令启动时固定，但抓包开关可能随时切换。
// 让 Bash 始终指向这个转发器（地址固定），由它按每条新连接读取当前状态：
//
//	捕获开 → MITM（录制）
//	捕获关 → 全局代理 / 直连（旁路）
//
// 这样运行中的脚本也会在下一次连接时切换路径，不需要重建 agent 或重启探测。
package server

import (
	"log"
	"path/filepath"
	"strings"

	"github.com/Quneice/CTF-PEA/internal/cabundle"
)

// captureForwardTarget 决定捕获感知转发器的上游：捕获开且 MITM 可用时走
// MITM（录制）；否则走全局代理（空 = 直连）。纯函数，便于测试。
func captureForwardTarget(trafficOn bool, mitmAddr, globalProxy string) string {
	mitmAddr = strings.TrimSpace(mitmAddr)
	if trafficOn && mitmAddr != "" {
		return mitmAddr
	}
	return strings.TrimSpace(globalProxy)
}

// newCaptureForwardProxy builds the agent-Bash forwarder. The upstream callback
// reads the live capture flag and global proxy on every connection.
func newCaptureForwardProxy(m *Manager) (*dynamicForwardProxy, error) {
	fp, err := newDynamicForwardProxy(func() string {
		if m == nil {
			return ""
		}
		trafficOn := m.traffic != nil && m.TrafficEnabled()
		mitm := ""
		if trafficOn {
			mitm = m.traffic.ProxyAddr()
		}
		return captureForwardTarget(trafficOn, mitm, m.GlobalProxy())
	})
	if err != nil {
		return nil, err
	}
	// Consulted only when the resolved upstream is empty: direct when no global
	// proxy is configured. (While capturing, the MITM is always the upstream.)
	fp.direct = func() bool {
		return m == nil || strings.TrimSpace(m.GlobalProxy()) == ""
	}
	return fp, nil
}

// initAgentEgress wires the capture-aware forwarder and the combined CA bundle.
// Both are best-effort: failures leave the previous per-state behavior intact
// (ProxyAddr/ProxyCACert) so capture still works, just not live-switchable.
func (m *Manager) initAgentEgress() {
	if m == nil {
		return
	}
	if fp, err := newCaptureForwardProxy(m); err == nil {
		m.captureForwardProxy = fp
	} else {
		log.Printf("[proxy] capture-aware forwarder disabled: %v", err)
	}
	if m.traffic == nil {
		return
	}
	mitmCA := m.traffic.CACertPath()
	bundlePath, err := cabundle.Build(cabundle.Options{
		MITMCAPath: mitmCA,
		OutDir:     filepath.Dir(mitmCA),
	})
	if err != nil {
		log.Printf("[proxy] agent CA bundle unavailable, falling back to per-state CA: %v", err)
		return
	}
	m.agentCABundle = bundlePath
}

// AgentBashProxyAddr returns the address agent Bash environments should use.
// The capture-aware forwarder is preferred; if it could not be created, fall
// back to the previous ProxyAddr behavior.
func (m *Manager) AgentBashProxyAddr() string {
	if m == nil {
		return ""
	}
	if m.captureForwardProxy != nil {
		return m.captureForwardProxy.Addr()
	}
	return m.ProxyAddr()
}

// AgentBashCA returns the CA bundle agent Bash environments should trust. It is
// the combined system-roots + MITM bundle when available; otherwise the old
// per-state MITM CA (empty when capture is off).
func (m *Manager) AgentBashCA() string {
	if m == nil {
		return ""
	}
	if m.agentCABundle != "" {
		return m.agentCABundle
	}
	return m.ProxyCACert()
}
