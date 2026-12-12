// egress_env.go —— 统一出口：把进程环境指向本地动态转发器。
//
// 设计目标：除 LLM 外，平台及它拉起的子进程默认经全局代理出网。实现上不逐个
// client 注代理，而是在启动时把 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY 指向
// dynamicForwardProxy（server/forward_proxy.go）：
//
//	子进程 / http.DefaultTransport → 127.0.0.1:<forwarder> → 捕获开: MITM → 全局代理
//	                                                        捕获关: 全局代理
//	                                                        未配置: 直连
//
// 转发器每次连接实时读取当前路由，所以切换全局代理/代理池/捕获开关无需重启。
// LLM 例外由 llmhttp.NewClient 显式 Proxy=nil 保证，不受这些变量影响。
package server

import (
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
)

// egressForwardAddr 是启动时安装的本地转发器地址（如 http://127.0.0.1:54321）。
// 用于让包内自有 client（资产探活等）绕开 http.ProxyFromEnvironment 的进程级
// 缓存，始终读取当前安装值。
var egressForwardAddr atomic.Value // string

// EgressEnv 返回应注入进程环境的一组 KEY=VALUE。forwardAddr 为空时返回 nil
// （不改变现有环境）。NO_PROXY 只放回环地址：本地 sidecar/MCP/RPC 绝不能经代理。
func EgressEnv(forwardAddr string) []string {
	forwardAddr = strings.TrimSpace(forwardAddr)
	if forwardAddr == "" {
		return nil
	}
	return []string{
		"HTTP_PROXY=" + forwardAddr,
		"HTTPS_PROXY=" + forwardAddr,
		"ALL_PROXY=" + forwardAddr,
		"http_proxy=" + forwardAddr,
		"https_proxy=" + forwardAddr,
		"all_proxy=" + forwardAddr,
		"NO_PROXY=127.0.0.1,localhost,::1",
		"no_proxy=127.0.0.1,localhost,::1",
		"NODE_USE_ENV_PROXY=1",
	}
}

// InstallEgressEnv 把 EgressEnv 写入当前进程。应在 server 开始对外服务前调用
// （desktop.Boot 在 NewManager 之后、启动 sidecar 之前）。
func InstallEgressEnv(forwardAddr string) {
	env := EgressEnv(forwardAddr)
	if len(env) == 0 {
		return
	}
	egressForwardAddr.Store(strings.TrimSpace(forwardAddr))
	for _, kv := range env {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		_ = os.Setenv(k, v)
	}
	// http.ProxyFromEnvironment 在进程内只缓存一次；Wails/其它框架可能在
	// startup 之前就调用过它。把默认 Transport 的 Proxy 换成实时解析函数，
	// 所有使用 http.DefaultTransport 的 client（资产导入、MCP HTTP、联网搜索、
	// 通知等）都能拿到转发器，不受缓存影响。LLM 客户端显式 Proxy=nil，不受影响。
	if tr, ok := http.DefaultTransport.(*http.Transport); ok {
		tr.Proxy = egressProxyFunc
	}
}

// EgressProxyURL 返回当前安装的本地转发器 URL；target 是回环地址时返回 nil
// （绝不把本地流量送进代理，避免自环）。未安装时返回 nil（直连）。
func EgressProxyURL(target string) *url.URL {
	raw, _ := egressForwardAddr.Load().(string)
	if strings.TrimSpace(raw) == "" || isLoopbackTarget(target) {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return nil
	}
	return u
}

// egressProxyFunc 是给 http.Transport.Proxy 用的函数形式。
func egressProxyFunc(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	return EgressProxyURL(req.URL.Host), nil
}

// isLoopbackTarget 判断 host/host:port 是否回环（127.0.0.0/8、::1、localhost）。
func isLoopbackTarget(hostport string) bool {
	host := strings.TrimSpace(hostport)
	if host == "" {
		return false
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
