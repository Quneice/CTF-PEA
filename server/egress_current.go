// egress_current.go —— “当前实际出口 IP”探测。
//
// 与 POST /api/settings/proxy/test 的区别：后者按表单/已保存配置分别测直连与
// 全局代理；本文件只回答一个问题——**此刻 agent/工具真正走的那条链路，出口 IP
// 是多少**。捕获开时经 MITM 探测（就是 agent 的路径），捕获关时经全局代理或直连。
package server

import (
	"context"
	"net/http"
	"strings"
	"time"
)

const (
	// currentEgressTTL 让多个页面/多次轮询共用一次外部探测。
	currentEgressTTL = 3 * time.Second
	// currentEgressTimeout 是单次探测的整体预算（含 TLS/代理握手）。
	currentEgressTimeout = 10 * time.Second
)

// currentEgressReport 是 GET /api/egress/ip 的返回体。
type currentEgressReport struct {
	OK         bool      `json:"ok"`
	IP         string    `json:"ip,omitempty"`
	Route      string    `json:"route"`       // capture_global | capture_direct | global | direct
	RouteLabel string    `json:"route_label"` // 中文说明，前端直接显示
	Via        string    `json:"via,omitempty"`
	LatencyMS  int64     `json:"latency_ms"`
	CheckedAt  time.Time `json:"checked_at"`
	Error      string    `json:"error,omitempty"`
}

// egressRouteFor 把“是否捕获 + 是否有全局代理”映射成路由与中文标签。纯函数。
func egressRouteFor(capture bool, global string) (route, label string) {
	global = strings.TrimSpace(global)
	switch {
	case capture && global != "":
		return "capture_global", "流量捕获 → 全局代理"
	case capture:
		return "capture_direct", "流量捕获 → 直连"
	case global != "":
		return "global", "全局代理"
	default:
		return "direct", "直连"
	}
}

// currentEgressTarget 决定探测地址与路由标签。
func (m *Manager) currentEgressTarget() (proxyAddr, caPEM, route, label string) {
	if m == nil {
		return "", "", "direct", "直连"
	}
	capture := m.traffic != nil && m.TrafficEnabled()
	global := strings.TrimSpace(m.GlobalProxy())
	route, label = egressRouteFor(capture, global)
	switch {
	case capture:
		return m.ProxyAddr(), m.ProxyCACert(), route, label
	case global != "":
		return global, "", route, label
	default:
		return "", "", route, label
	}
}

// probeCurrentEgressFn 是测试注入点：默认真的发请求。
var probeCurrentEgressFn = probeEgress

// invalidateEgressCache 让下一次 CurrentEgress 立即重新探测。代理/捕获/池切换
// 后调用，避免顶栏最多 3 秒仍显示旧出口。
func (m *Manager) invalidateEgressCache() {
	if m == nil {
		return
	}
	m.egressMu.Lock()
	m.egressCache = nil
	m.egressCachedAt = time.Time{}
	m.egressMu.Unlock()
}

// CurrentEgress 返回当前链路的出口 IP；3 秒内的并发/重复调用共用一次探测。
func (m *Manager) CurrentEgress(ctx context.Context) currentEgressReport {
	if m == nil {
		return currentEgressReport{Route: "direct", RouteLabel: "直连", Error: "服务未初始化", CheckedAt: time.Now()}
	}
	m.egressMu.Lock()
	if m.egressCache != nil && time.Since(m.egressCachedAt) < currentEgressTTL {
		rep := *m.egressCache
		m.egressMu.Unlock()
		return rep
	}
	if ch := m.egressInflight; ch != nil {
		m.egressMu.Unlock()
		select {
		case <-ch:
			m.egressMu.Lock()
			rep := currentEgressReport{Route: "direct", RouteLabel: "直连", Error: "探测未完成", CheckedAt: time.Now()}
			if m.egressCache != nil {
				rep = *m.egressCache
			}
			m.egressMu.Unlock()
			return rep
		case <-ctx.Done():
			return currentEgressReport{OK: false, Route: "unknown", RouteLabel: "探测被取消", Error: ctx.Err().Error(), CheckedAt: time.Now()}
		}
	}
	ch := make(chan struct{})
	m.egressInflight = ch
	m.egressMu.Unlock()

	// 用后台 ctx：发起请求的浏览器断开不应让其他等待者永远停在 inflight。
	probeCtx, cancel := context.WithTimeout(context.Background(), currentEgressTimeout)
	rep := m.runCurrentEgressProbe(probeCtx)
	cancel()

	m.egressMu.Lock()
	m.egressCache = &rep
	m.egressCachedAt = time.Now()
	m.egressInflight = nil
	close(ch)
	m.egressMu.Unlock()
	return rep
}

func (m *Manager) runCurrentEgressProbe(ctx context.Context) currentEgressReport {
	proxyAddr, caPEM, route, label := m.currentEgressTarget()
	res := probeCurrentEgressFn(ctx, proxyAddr, caPEM, m.egressProbes(), currentEgressTimeout)
	rep := currentEgressReport{
		OK:         res.OK,
		IP:         res.ExitIP,
		Route:      route,
		RouteLabel: label,
		Via:        res.Via,
		LatencyMS:  res.LatencyMS,
		CheckedAt:  time.Now(),
	}
	if !res.OK {
		rep.Error = res.Error
	}
	return rep
}

// getCurrentEgress 是 GET /api/egress/ip 的 handler。
func (s *Server) getCurrentEgress(w http.ResponseWriter, r *http.Request) {
	rep := s.m.CurrentEgress(r.Context())
	writeJSON(w, http.StatusOK, rep)
}
