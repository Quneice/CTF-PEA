package agent

// egressProxyBlock 是代码拥有的出口代理约束段：仅在配置了全局代理时追加。
// 与 workerTrafficBlock 一样不落库，避免用户编辑提示词时把红线删掉。
func egressProxyBlock() string {
	if !globalEgressOn() {
		return ""
	}
	return "\n\n**出口代理约束**：\n" +
		"- 平台的 HTTP(S) 流量已自动经全局代理出网；Bash 里的 curl/wget/git/python-requests 等无需手动加 -x。\n" +
		"- SSH/nc/nmap/masscan/fscan 等原始 TCP 工具不读 HTTP_PROXY：优先使用工具原生代理参数（nmap --proxies、fscan -proxy、ssh -o ProxyCommand=...），否则会直连并暴露真实 IP。\n" +
		"- 确实必须直连时，在 fact/结论里注明“该步骤直连，未经全局代理”。"
}
