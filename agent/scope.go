package agent

import (
	"context"
	"encoding/json"
	"net"
	"path/filepath"
	"regexp"
	"strings"

	actool "github.com/Autumn-27/norma/tool"
)

// ScopeChecker is the task's hard authorization boundary, implemented by
// db.TaskScopeChecker. The tool execution layer calls it before any network
// tool runs; it is deliberately independent from intercept rules.
type ScopeChecker interface {
	Enforce() bool
	Check(target string) (bool, string)
}

// EnforceToolScope wraps every tool with a scope check. Network tools extract
// their targets from structured arguments or shell commands; everything else
// passes through unchanged. The wrapper sits after AugmentTools, so it also
// covers deferred MCP/pentest tools invoked through ExecuteExtraTool.
func EnforceToolScope(tools []actool.CoreTool, checker ScopeChecker) []actool.CoreTool {
	if checker == nil {
		return tools
	}
	out := make([]actool.CoreTool, 0, len(tools))
	for _, tool := range tools {
		if tool == nil {
			continue
		}
		out = append(out, &scopedTool{CoreTool: tool, checker: checker})
	}
	return out
}

type scopedTool struct {
	actool.CoreTool
	checker ScopeChecker
}

func (t *scopedTool) Call(ctx context.Context, in json.RawMessage, tc *actool.ToolContext) (actool.Result, error) {
	if t.checker != nil && t.checker.Enforce() {
		for _, target := range scopeTargetsForTool(t.Name(), in) {
			if ok, reason := t.checker.Check(target); !ok {
				return actool.Errorf("【CTF-PENTEST 平台硬性边界·非目标防御】" + reason +
					"。此限制不依赖拦截规则开关，也不会被审批规则绕过；请只测试任务 scope 内的目标。"), nil
			}
		}
	}
	return t.CoreTool.Call(ctx, in, tc)
}

// scopeTargetsForTool returns the network destinations a tool call would touch.
// It intentionally ignores non-network tools (file reads, report_finding, ...),
// so evidence text containing URLs cannot block legitimate writes.
func scopeTargetsForTool(name string, input json.RawMessage) []string {
	switch name {
	case "WebFetch", "ExecuteExtraTool":
		return extractJSONTargets(input)
	case "Bash", "shell_open":
		var in struct {
			Command string `json:"command"`
		}
		_ = json.Unmarshal(input, &in)
		return bashTargets(in.Command)
	case "shell_send":
		var in struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal(input, &in)
		return bashTargets(in.Text)
	default:
		if strings.HasPrefix(name, "mcp__") || strings.Contains(strings.ToLower(name), "pentest") {
			return extractJSONTargets(input)
		}
		return nil
	}
}

var urlTargetRe = regexp.MustCompile(`https?://[^\s"'<>\\]+`)

var targetKeys = map[string]bool{
	"url": true, "targeturl": true, "target": true, "host": true, "hostname": true,
	"ip": true, "domain": true, "apihost": true, "urltext": true, "endpoint": true,
	"address": true, "rhost": true, "lhost": true, "baseurl": true, "targethost": true,
	"server": true, "net": true, "cidr": true, "targetip": true, "dest": true, "destination": true,
}

func extractJSONTargets(input json.RawMessage) []string {
	var root any
	if err := json.Unmarshal(input, &root); err != nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	var walk func(key string, v any)
	walk = func(key string, v any) {
		switch x := v.(type) {
		case string:
			keyNorm := normalizeTargetKey(key)
			if targetKeys[keyNorm] {
				add(x)
			}
			for _, u := range urlTargetRe.FindAllString(x, -1) {
				add(u)
			}
			if ip, ok := ipOrCIDRToken(x); ok {
				add(ip)
			}
		case map[string]any:
			for k, val := range x {
				walk(k, val)
			}
		case []any:
			for _, item := range x {
				walk(key, item)
			}
		}
	}
	walk("", root)
	return out
}

func normalizeTargetKey(key string) string {
	key = strings.ToLower(strings.TrimSpace(key))
	key = strings.ReplaceAll(key, "_", "")
	key = strings.ReplaceAll(key, "-", "")
	return key
}

func ipOrCIDRToken(raw string) (string, bool) {
	t := strings.Trim(raw, " \t\r\n,;()[]{}'\"`<>")
	if t == "" {
		return "", false
	}
	if _, _, err := net.ParseCIDR(t); err == nil {
		return t, true
	}
	host := t
	if h, _, err := net.SplitHostPort(t); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if net.ParseIP(host) != nil {
		return t, true
	}
	return "", false
}

// bashTargets only inspects commands that actually invoke a network-facing CLI.
// Package managers, builds, git, and plain file work are deliberately exempt:
// blocking their outbound traffic would break normal tool installation without
// protecting a target.
func bashTargets(command string) []string {
	if !bashHasNetworkTool(command, 0) {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	add := func(s string) {
		s = strings.Trim(s, " \t\r\n,;()[]{}'\"`<>")
		if s == "" || seen[s] {
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	for _, u := range urlTargetRe.FindAllString(command, -1) {
		add(u)
	}
	for _, field := range strings.Fields(command) {
		field = strings.Trim(field, " \t\r\n,;()[]{}'\"`<>|&")
		if field == "" {
			continue
		}
		if u := urlTargetRe.FindString(field); u != "" {
			add(u)
			continue
		}
		if ip, ok := ipOrCIDRToken(field); ok {
			add(ip)
		}
	}
	return out
}

// networkCLIs are commands whose positional/flag arguments may name a target.
// The list is intentionally biased toward pentest/recon tooling; package
// managers and build tools are excluded on purpose.
var networkCLIs = map[string]bool{
	"curl": true, "wget": true, "nmap": true, "fscan": true, "masscan": true,
	"sqlmap": true, "nuclei": true, "ffuf": true, "gobuster": true, "dirb": true,
	"dirsearch": true, "nikto": true, "whatweb": true, "hydra": true, "medusa": true,
	"nc": true, "ncat": true, "netcat": true, "socat": true, "ssh": true, "scp": true,
	"sftp": true, "ftp": true, "telnet": true, "ping": true, "traceroute": true,
	"tracepath": true, "dig": true, "nslookup": true, "host": true, "whois": true,
	"msfconsole": true, "redis-cli": true, "mysql": true, "psql": true, "mongo": true,
	"mongosh": true, "smbclient": true, "rpcclient": true, "chisel": true,
	"frpc": true, "frps": true, "ldapsearch": true,
}

func bashHasNetworkTool(command string, depth int) bool {
	if depth > 2 {
		return false
	}
	segments := strings.FieldsFunc(command, func(r rune) bool {
		switch r {
		case ';', '|', '&', '\n', '\r':
			return true
		}
		return false
	})
	for _, segment := range segments {
		fields := strings.Fields(strings.TrimSpace(segment))
		for len(fields) > 0 {
			head := strings.Trim(fields[0], "'\"`")
			if head == "sudo" || head == "env" || (strings.Contains(head, "=") && !strings.Contains(head, "://")) {
				fields = fields[1:]
				continue
			}
			base := strings.ToLower(filepath.Base(head))
			if networkCLIs[base] || strings.HasPrefix(base, "impacket-") {
				return true
			}
			// bash -c '<network command>' — inspect the nested command text.
			if (base == "bash" || base == "sh" || base == "zsh") && len(fields) > 2 {
				for i, f := range fields[1:] {
					if f == "-c" && i+2 < len(fields) {
						return bashHasNetworkTool(strings.Join(fields[i+2:], " "), depth+1)
					}
				}
			}
			break
		}
	}
	return false
}
