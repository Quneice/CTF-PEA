// egress_warning.go —— 原始 TCP 出网告警。
//
// 全局代理通过 HTTP_PROXY/ALL_PROXY 注入，只对 HTTP(S) 客户端生效。SSH/nc/
// 端口扫描这类原始 TCP 不读这些变量，会直连并暴露真实 IP。产品策略是“原生
// 代理参数 + 告警”，不阻断：命中时在工具结果前插入一段提示，模型与操作者都能
// 看到，并优先改用工具自己的代理参数。
package agent

import (
	"strings"

	"github.com/Autumn-27/norma/llm"
	actool "github.com/Autumn-27/norma/tool"
)

const egressWarningText = "[egress-warning] 检测到原始 TCP 工具（ssh/nc/端口扫描等）：HTTP(S)_PROXY 对它们无效，本次连接可能直连并暴露真实 IP。请优先使用工具原生代理参数（nmap --proxies、fscan -proxy、ssh -o ProxyCommand=...）或经代理跳板执行。"

// rawTCPTools 是常见的不读 HTTP 代理、直连目标端口的工具。
var rawTCPTools = map[string]bool{
	"ssh": true, "scp": true, "sftp": true, "sshpass": true,
	"nc": true, "ncat": true, "netcat": true, "telnet": true, "socat": true,
	"nmap": true, "masscan": true, "fscan": true, "hydra": true, "medusa": true,
	"redis-cli": true, "mysql": true, "mariadb": true, "psql": true, "mssql-cli": true,
	"smbclient": true, "rpcclient": true, "rdesktop": true, "xfreerdp": true,
}

// impacketTools 是常见的 Impacket 脚本（直连 SMB/WinRM/MSSQL 等）。
var impacketTools = map[string]bool{
	"psexec": true, "smbexec": true, "wmiexec": true, "atexec": true, "dcomexec": true,
	"secretsdump": true, "ntlmrelayx": true, "getnpusers": true, "getuserspns": true,
	"mssqlclient": true, "rpcdump": true, "lookupsid": true, "samrdump": true,
}

// withEgressWarning prepends the warning as its own text block so both the model
// (tool_result) and the activity stream see it before the command output.
func withEgressWarning(r actool.Result, warning string) actool.Result {
	if warning == "" {
		return r
	}
	r.Content = append([]llm.ContentBlock{llm.TextBlock(warning + "\n\n")}, r.Content...)
	return r
}

func egressWarningForCommand(command string) string {
	if !globalEgressOn() {
		return ""
	}
	lower := strings.ToLower(command)
	if hasProxyHint(lower) || !containsRawTCPTool(command) {
		return ""
	}
	return egressWarningText
}

// hasProxyHint 认为命令已经显式要求走代理（各工具原生参数或环境变量），不再告警。
func hasProxyHint(lower string) bool {
	for _, marker := range []string{
		"--proxy", "-proxy", "--proxies", "proxycommand",
		"-socks5", "--socks5", "all_proxy", "http_proxy", "https_proxy",
		"proxychains", " -x ", "-xhttp",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

// containsRawTCPTool 把命令按 shell 分隔符切成简单命令，只看每段的第一个词
// （跳过 sudo/env/赋值/循环关键字等包装），避免 "echo ssh" / "grep nmap" 误报。
// Impacket 脚本常以 python3 xxx.py 出现，所以额外扫描所有词。
func containsRawTCPTool(command string) bool {
	norm := strings.NewReplacer("&&", "\n", "||", "\n", "|", "\n", ";", "\n", "\r", "\n").Replace(command)
	for _, segment := range strings.Split(norm, "\n") {
		fields := strings.Fields(segment)
		if len(fields) == 0 {
			continue
		}
		i := skipCommandPrefix(fields)
		if i < len(fields) {
			name := commandBase(fields[i])
			if rawTCPTools[name] && !isListenerCommand(name, segment) {
				return true
			}
		}
		for _, f := range fields {
			if isImpacketTool(commandBase(f)) {
				return true
			}
		}
	}
	return false
}

// skipCommandPrefix 跳过 sudo/env/nohup/timeout/xargs/循环关键字与选项，返回
// 真正的命令词下标。timeout 的时长不是命令，单独处理。
func skipCommandPrefix(fields []string) int {
	i := 0
	for i < len(fields) {
		f := fields[i]
		switch {
		case f == "timeout":
			i++
			for i < len(fields) && strings.HasPrefix(fields[i], "-") {
				if flagsWithValue[fields[i]] && i+1 < len(fields) {
					i += 2
				} else {
					i++
				}
			}
			if i < len(fields) { // duration
				i++
			}
		case f == "sudo", f == "env", f == "nohup", f == "xargs",
			f == "do", f == "then", f == "else", f == "elif", f == "if",
			f == "while", f == "until", f == "for", f == "{", f == "(":
			i++
		case strings.HasPrefix(f, "-"):
			if flagsWithValue[f] && i+1 < len(fields) {
				i += 2
			} else {
				i++
			}
		case strings.Contains(f, "="):
			i++
		default:
			return i
		}
	}
	return i
}

// flagsWithValue 覆盖包装器常见的“选项 + 值”形式（sudo -u user、timeout -s KILL …）。
var flagsWithValue = map[string]bool{
	"-u": true, "-g": true, "-p": true, "-c": true, "-h": true, "-r": true,
	"-t": true, "-U": true, "-C": true, "-D": true, "-I": true, "-n": true,
	"-P": true, "-L": true, "-s": true, "-k": true, "-S": true,
}

// commandBase 取可执行文件名（去目录、去 .exe、小写）。
func commandBase(raw string) string {
	name := raw
	if j := strings.LastIndexAny(name, `/\`); j >= 0 {
		name = name[j+1:]
	}
	return strings.ToLower(strings.TrimSuffix(name, ".exe"))
}

func isImpacketTool(name string) bool {
	return impacketTools[strings.TrimSuffix(name, ".py")]
}

// isListenerCommand 放过 nc -l 这类“监听等待回连”的命令：它们不主动出网，
// 不会泄露真实 IP。反向 shell 的主动连接（nc host port）仍然告警。
func isListenerCommand(name, segment string) bool {
	if name != "nc" && name != "ncat" && name != "netcat" {
		return false
	}
	lower := strings.ToLower(segment)
	return strings.Contains(lower, " -l") || strings.Contains(lower, "--listen")
}
