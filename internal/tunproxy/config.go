package tunproxy

import (
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// DefaultProxyDNS resolves target domains through the proxy rules (DoH over
// the selected proxy node). DefaultDirectDNS is only used by nameserver-policy
// entries for proxy endpoints/LLM hosts, never for target domains.
var (
	DefaultProxyDNS  = []string{"https://223.5.5.5/dns-query"}
	DefaultDirectDNS = []string{"223.5.5.5"}
)

const (
	proxyGroupName = "CTFP-PROXY"
	defaultStack   = "system"
	defaultMTU     = 1500
)

// HostFromURL extracts the hostname from an http(s) URL.
func HostFromURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("empty url")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("parse url: %w", err)
	}
	if !strings.EqualFold(u.Scheme, "http") && !strings.EqualFold(u.Scheme, "https") {
		return "", fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return "", fmt.Errorf("missing host")
	}
	return host, nil
}

// IsLoopbackHost reports whether host is localhost / a loopback IP.
func IsLoopbackHost(host string) bool {
	host = strings.TrimSpace(strings.Trim(host, "[]"))
	if host == "" {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// NodeName maps a pool entry id to a stable mihomo proxy node name.
func NodeName(entryID string) string {
	var b strings.Builder
	b.WriteString("ctfp-")
	for _, r := range entryID {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9',
			r == '.', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	return b.String()
}

type mihomoConfig struct {
	Mode               string       `yaml:"mode"`
	FindProcessMode    string       `yaml:"find-process-mode"`
	IPv6               bool         `yaml:"ipv6"`
	AllowLan           bool         `yaml:"allow-lan"`
	LogLevel           string       `yaml:"log-level"`
	ExternalController string       `yaml:"external-controller"`
	Secret             string       `yaml:"secret"`
	Tun                tunBlock     `yaml:"tun"`
	DNS                dnsBlock     `yaml:"dns"`
	Proxies            []proxyNode  `yaml:"proxies"`
	ProxyGroups        []proxyGroup `yaml:"proxy-groups"`
	Rules              []string     `yaml:"rules"`
}

type tunBlock struct {
	Enable              bool   `yaml:"enable"`
	Stack               string `yaml:"stack"`
	AutoRoute           bool   `yaml:"auto-route"`
	AutoDetectInterface bool   `yaml:"auto-detect-interface"`
	StrictRoute         bool   `yaml:"strict-route"`
	DNSMode             string `yaml:"dns-mode"`
	MTU                 int    `yaml:"mtu"`
}

type dnsBlock struct {
	Enable                bool                `yaml:"enable"`
	Listen                string              `yaml:"listen"`
	EnhancedMode          string              `yaml:"enhanced-mode"`
	RespectRules          bool                `yaml:"respect-rules"`
	Nameserver            []string            `yaml:"nameserver"`
	ProxyServerNameserver []string            `yaml:"proxy-server-nameserver"`
	NameserverPolicy      map[string][]string `yaml:"nameserver-policy,omitempty"`
}

type proxyNode struct {
	Name     string `yaml:"name"`
	Type     string `yaml:"type"`
	Server   string `yaml:"server"`
	Port     int    `yaml:"port"`
	Username string `yaml:"username,omitempty"`
	Password string `yaml:"password,omitempty"`
	TLS      bool   `yaml:"tls,omitempty"`
}

type proxyGroup struct {
	Name    string   `yaml:"name"`
	Type    string   `yaml:"type"`
	Proxies []string `yaml:"proxies"`
}

type parsedProxy struct {
	scheme   string
	host     string
	port     int
	username string
	password string
}

func parseProxyURL(raw string) (parsedProxy, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return parsedProxy{}, Errorf(CodeMihomoInvalid, "代理地址不合法: %s", maskURL(raw))
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "http", "https", "socks5":
	default:
		return parsedProxy{}, Errorf(CodeMihomoInvalid, "不支持的代理协议: %s", scheme)
	}
	host := u.Hostname()
	if host == "" {
		return parsedProxy{}, Errorf(CodeMihomoInvalid, "代理缺少主机地址")
	}
	port := 0
	if ps := u.Port(); ps != "" {
		n, err := strconv.Atoi(ps)
		if err != nil || n < 1 || n > 65535 {
			return parsedProxy{}, Errorf(CodeMihomoInvalid, "代理端口不合法: %s", ps)
		}
		port = n
	} else {
		switch scheme {
		case "https":
			port = 443
		case "socks5":
			port = 1080
		default:
			port = 80
		}
	}
	p := parsedProxy{scheme: scheme, host: host, port: port}
	if u.User != nil {
		p.username = u.User.Username()
		p.password, _ = u.User.Password()
	}
	return p, nil
}

func maskURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u == nil {
		return "***"
	}
	if u.User != nil {
		u.User = url.User("***")
	}
	return u.String()
}

func toNodeName(ep ProxyEndpoint) string {
	if strings.TrimSpace(ep.ID) == "" {
		return NodeName(ep.URL)
	}
	return NodeName(ep.ID)
}

// RenderConfig renders the managed mihomo configuration and its exemption
// summary. Rules are deterministic: loopback guards, local proxy process
// exemptions, remote proxy endpoint exemptions, LLM exemptions, UDP reject,
// then MATCH to the select group.
func RenderConfig(in ConfigInput) ([]byte, RulesSummary, error) {
	if len(in.Pool) == 0 {
		return nil, RulesSummary{}, Errorf(CodeNoUpstreamProxy, "未配置上行代理，无法开启 TUN")
	}
	activeIdx := 0
	if in.ActiveID != "" {
		found := false
		for i, ep := range in.Pool {
			if ep.ID == in.ActiveID {
				activeIdx = i
				found = true
				break
			}
		}
		if !found {
			return nil, RulesSummary{}, Errorf(CodeNoUpstreamProxy, "active 代理 %q 不在代理池中", in.ActiveID)
		}
	}

	proxyDNS := append([]string(nil), in.ProxyDNS...)
	if len(proxyDNS) == 0 {
		proxyDNS = append([]string(nil), DefaultProxyDNS...)
	}
	directDNS := append([]string(nil), in.DirectDNS...)
	if len(directDNS) == 0 {
		directDNS = append([]string(nil), DefaultDirectDNS...)
	}
	stack := strings.TrimSpace(in.Stack)
	if stack == "" {
		stack = defaultStack
	}

	procs := map[string]string{}     // rule -> key
	endpoints := map[string]string{} // rule -> key
	llmHosts := map[string]string{}  // rule -> key
	policy := map[string][]string{}  // hostname -> direct DNS
	addPolicy := func(host string) {
		if host == "" || net.ParseIP(host) != nil {
			return
		}
		policy[host] = append([]string(nil), directDNS...)
	}

	classify := func(ep ProxyEndpoint, isLLM bool) error {
		p, err := parseProxyURL(ep.URL)
		if err != nil {
			return err
		}
		if IsLoopbackHost(p.host) {
			if ep.Process == nil || (strings.TrimSpace(ep.Process.Name) == "" && strings.TrimSpace(ep.Process.Path) == "") {
				return Errorf(CodeLocalProxyProcessUnresolved, "本地代理进程未解析: %s", maskURL(ep.URL))
			}
			var rule string
			if path := strings.TrimSpace(ep.Process.Path); path != "" {
				rule = "PROCESS-PATH," + path + ",DIRECT"
			} else {
				rule = "PROCESS-NAME," + strings.TrimSpace(ep.Process.Name) + ",DIRECT"
			}
			procs[rule] = rule
			return nil
		}
		var rule string
		if ip := net.ParseIP(p.host); ip != nil {
			if v4 := ip.To4(); v4 != nil {
				rule = "IP-CIDR," + v4.String() + "/32,DIRECT,no-resolve"
			} else {
				rule = "IP-CIDR6," + ip.String() + "/128,DIRECT,no-resolve"
			}
		} else {
			host := strings.ToLower(p.host)
			rule = "DOMAIN," + host + ",DIRECT"
			addPolicy(host)
		}
		_ = isLLM
		endpoints[rule] = rule
		return nil
	}

	nodes := make([]proxyNode, 0, len(in.Pool))
	groupOrder := make([]string, 0, len(in.Pool))
	for i, ep := range in.Pool {
		p, err := parseProxyURL(ep.URL)
		if err != nil {
			return nil, RulesSummary{}, err
		}
		if err := classify(ep, false); err != nil {
			return nil, RulesSummary{}, err
		}
		node := proxyNode{
			Name:     toNodeName(ep),
			Type:     "http",
			Server:   p.host,
			Port:     p.port,
			Username: p.username,
			Password: p.password,
		}
		if p.scheme == "socks5" {
			node.Type = "socks5"
		} else if p.scheme == "https" {
			node.TLS = true
		}
		nodes = append(nodes, node)
		if i == activeIdx {
			groupOrder = append(groupOrder, node.Name)
		}
	}
	for _, ep := range in.Pool {
		name := toNodeName(ep)
		if len(groupOrder) > 0 && groupOrder[0] == name {
			continue
		}
		groupOrder = append(groupOrder, name)
	}
	for _, ep := range in.LLMProxies {
		if strings.TrimSpace(ep.URL) == "" {
			continue
		}
		if err := classify(ep, true); err != nil {
			return nil, RulesSummary{}, err
		}
	}
	for _, rawHost := range in.LLMHosts {
		host := strings.TrimSpace(strings.Trim(rawHost, "[]"))
		if host == "" {
			continue
		}
		var rule string
		if ip := net.ParseIP(host); ip != nil {
			if v4 := ip.To4(); v4 != nil {
				rule = "IP-CIDR," + v4.String() + "/32,DIRECT,no-resolve"
			} else {
				rule = "IP-CIDR6," + ip.String() + "/128,DIRECT,no-resolve"
			}
		} else {
			host = strings.ToLower(host)
			rule = "DOMAIN," + host + ",DIRECT"
			addPolicy(host)
		}
		llmHosts[rule] = rule
	}

	sortedKeys := func(m map[string]string) []string {
		out := make([]string, 0, len(m))
		for k := range m {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}

	rules := []string{
		"IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
		"IP-CIDR6,::1/128,DIRECT,no-resolve",
	}
	rules = append(rules, sortedKeys(procs)...)
	rules = append(rules, sortedKeys(endpoints)...)
	rules = append(rules, sortedKeys(llmHosts)...)
	rules = append(rules,
		"NETWORK,UDP,REJECT",
		"MATCH,"+proxyGroupName,
	)

	cfg := mihomoConfig{
		Mode:               "rule",
		FindProcessMode:    "always",
		IPv6:               true,
		AllowLan:           false,
		LogLevel:           "info",
		ExternalController: in.ControllerAddr,
		Secret:             in.Secret,
		Tun: tunBlock{
			Enable:              true,
			Stack:               stack,
			AutoRoute:           true,
			AutoDetectInterface: true,
			StrictRoute:         true,
			DNSMode:             "native",
			MTU:                 defaultMTU,
		},
		DNS: dnsBlock{
			Enable:                true,
			Listen:                in.DNSListenAddr,
			EnhancedMode:          "redir-host",
			RespectRules:          true,
			Nameserver:            proxyDNS,
			ProxyServerNameserver: append([]string(nil), proxyDNS...),
			NameserverPolicy:      policy,
		},
		Proxies: nodes,
		ProxyGroups: []proxyGroup{{
			Name:    proxyGroupName,
			Type:    "select",
			Proxies: groupOrder,
		}},
		Rules: rules,
	}
	out, err := yaml.Marshal(&cfg)
	if err != nil {
		return nil, RulesSummary{}, fmt.Errorf("marshal mihomo config: %w", err)
	}
	summary := RulesSummary{
		ExemptProxyEndpoints:  len(endpoints),
		ExemptLocalProxyProcs: len(procs),
		ExemptLLMHosts:        len(llmHosts),
	}
	return out, summary, nil
}

// WriteConfig atomically writes the config file with 0600 permissions.
func WriteConfig(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".config-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil && !os.IsPermission(err) {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	if err := os.Chmod(path, 0o600); err != nil && !os.IsPermission(err) {
		return err
	}
	return nil
}
