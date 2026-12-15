package tunproxy

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

type testConfig struct {
	Mode               string          `yaml:"mode"`
	FindProcessMode    string          `yaml:"find-process-mode"`
	IPv6               bool            `yaml:"ipv6"`
	AllowLan           bool            `yaml:"allow-lan"`
	ExternalController string          `yaml:"external-controller"`
	Secret             string          `yaml:"secret"`
	Tun                testTun         `yaml:"tun"`
	DNS                testDNS         `yaml:"dns"`
	Proxies            []testProxyNode `yaml:"proxies"`
	ProxyGroups        []testGroup     `yaml:"proxy-groups"`
	Rules              []string        `yaml:"rules"`
}

type testTun struct {
	Enable              bool   `yaml:"enable"`
	Stack               string `yaml:"stack"`
	AutoRoute           bool   `yaml:"auto-route"`
	AutoDetectInterface bool   `yaml:"auto-detect-interface"`
	StrictRoute         bool   `yaml:"strict-route"`
	DNSMode             string `yaml:"dns-mode"`
}

type testDNS struct {
	Enable                bool                `yaml:"enable"`
	Listen                string              `yaml:"listen"`
	EnhancedMode          string              `yaml:"enhanced-mode"`
	RespectRules          bool                `yaml:"respect-rules"`
	Nameserver            []string            `yaml:"nameserver"`
	ProxyServerNameserver []string            `yaml:"proxy-server-nameserver"`
	NameserverPolicy      map[string][]string `yaml:"nameserver-policy"`
}

type testProxyNode struct {
	Name     string `yaml:"name"`
	Type     string `yaml:"type"`
	Server   string `yaml:"server"`
	Port     int    `yaml:"port"`
	Username string `yaml:"username"`
	Password string `yaml:"password"`
	TLS      bool   `yaml:"tls"`
}

type testGroup struct {
	Name    string   `yaml:"name"`
	Type    string   `yaml:"type"`
	Proxies []string `yaml:"proxies"`
}

func TestRenderConfigPoolNodesAndRules(t *testing.T) {
	in := ConfigInput{
		ControllerAddr: "127.0.0.1:19090",
		Secret:         "s3cret",
		DNSListenAddr:  "127.0.0.1:1053",
		ProxyDNS:       []string{"https://223.5.5.5/dns-query"},
		DirectDNS:      []string{"223.5.5.5"},
		Pool: []ProxyEndpoint{
			{ID: "a", URL: "http://u:p@1.2.3.4:8080"},
			{ID: "b", URL: "https://5.6.7.8:8443"},
			{ID: "c", URL: "socks5://user:pass@127.0.0.1:1080", Process: &LocalProcess{Name: "clash-verge.exe"}},
		},
		ActiveID: "b",
		LLMHosts: []string{"api.openai.com"},
		LLMProxies: []ProxyEndpoint{
			{URL: "http://9.9.9.9:3128"},
		},
	}
	raw, summary, err := RenderConfig(in)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	var cfg testConfig
	if err := yaml.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("yaml unmarshal: %v\n%s", err, raw)
	}
	if cfg.Mode != "rule" || cfg.FindProcessMode != "always" || !cfg.IPv6 || cfg.AllowLan {
		t.Fatalf("top-level config wrong: %+v", cfg)
	}
	if cfg.ExternalController != in.ControllerAddr || cfg.Secret != in.Secret {
		t.Fatalf("controller/secret = %q/%q", cfg.ExternalController, cfg.Secret)
	}
	if !cfg.Tun.Enable || cfg.Tun.Stack != "system" || !cfg.Tun.AutoRoute || !cfg.Tun.AutoDetectInterface ||
		!cfg.Tun.StrictRoute || cfg.Tun.DNSMode != "native" {
		t.Fatalf("tun config wrong: %+v", cfg.Tun)
	}
	if !cfg.DNS.Enable || cfg.DNS.Listen != in.DNSListenAddr || cfg.DNS.EnhancedMode != "redir-host" || !cfg.DNS.RespectRules {
		t.Fatalf("dns config wrong: %+v", cfg.DNS)
	}
	if strings.Join(cfg.DNS.Nameserver, ",") != strings.Join(in.ProxyDNS, ",") {
		t.Fatalf("nameserver = %v", cfg.DNS.Nameserver)
	}
	if strings.Join(cfg.DNS.ProxyServerNameserver, ",") != strings.Join(in.ProxyDNS, ",") {
		t.Fatalf("proxy-server-nameserver = %v", cfg.DNS.ProxyServerNameserver)
	}
	if len(cfg.Proxies) != 3 {
		t.Fatalf("proxies = %+v", cfg.Proxies)
	}
	byName := map[string]testProxyNode{}
	for _, p := range cfg.Proxies {
		byName[p.Name] = p
	}
	a, ok := byName[NodeName("a")]
	if !ok || a.Type != "http" || a.Server != "1.2.3.4" || a.Port != 8080 || a.Username != "u" || a.Password != "p" || a.TLS {
		t.Fatalf("node a = %+v", a)
	}
	b, ok := byName[NodeName("b")]
	if !ok || b.Type != "http" || b.Server != "5.6.7.8" || b.Port != 8443 || !b.TLS {
		t.Fatalf("node b = %+v", b)
	}
	c, ok := byName[NodeName("c")]
	if !ok || c.Type != "socks5" || c.Server != "127.0.0.1" || c.Port != 1080 || c.Username != "user" || c.Password != "pass" {
		t.Fatalf("node c = %+v", c)
	}
	if len(cfg.ProxyGroups) != 1 || cfg.ProxyGroups[0].Name != "CTFP-PROXY" || cfg.ProxyGroups[0].Type != "select" {
		t.Fatalf("proxy groups = %+v", cfg.ProxyGroups)
	}
	group := strings.Join(cfg.ProxyGroups[0].Proxies, ",")
	for _, id := range []string{"a", "b", "c"} {
		if !strings.Contains(group, NodeName(id)) {
			t.Fatalf("group %q missing %s", group, NodeName(id))
		}
	}
	if len(cfg.Rules) < 6 {
		t.Fatalf("rules too short: %v", cfg.Rules)
	}
	if cfg.Rules[0] != "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve" || cfg.Rules[1] != "IP-CIDR6,::1/128,DIRECT,no-resolve" {
		t.Fatalf("loopback rules = %v", cfg.Rules[:2])
	}
	if cfg.Rules[len(cfg.Rules)-1] != "MATCH,CTFP-PROXY" {
		t.Fatalf("last rule = %q", cfg.Rules[len(cfg.Rules)-1])
	}
	joined := strings.Join(cfg.Rules, "\n")
	for _, want := range []string{
		"PROCESS-NAME,clash-verge.exe,DIRECT",
		"DOMAIN,api.openai.com,DIRECT",
		"IP-CIDR,9.9.9.9/32,DIRECT,no-resolve",
		"NETWORK,UDP,REJECT",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("rules missing %q:\n%s", want, joined)
		}
	}
	for _, banned := range []string{"IP-CIDR,10.", "IP-CIDR,192.168.", "IP-CIDR,172.16."} {
		if strings.Contains(joined, banned) {
			t.Errorf("rules must not exempt RFC1918: %q\n%s", banned, joined)
		}
	}
	if idxProcess, idxEndpoint, idxUDP, idxMatch := strings.Index(joined, "PROCESS-NAME,clash-verge.exe,DIRECT"),
		strings.Index(joined, "IP-CIDR,9.9.9.9/32,DIRECT,no-resolve"),
		strings.Index(joined, "NETWORK,UDP,REJECT"),
		strings.Index(joined, "MATCH,CTFP-PROXY"); !(idxProcess < idxUDP && idxEndpoint < idxUDP && idxUDP < idxMatch) {
		t.Fatalf("rule ordering wrong:\n%s", joined)
	}
	if policy := cfg.DNS.NameserverPolicy["api.openai.com"]; strings.Join(policy, ",") != "223.5.5.5" {
		t.Fatalf("nameserver-policy[api.openai.com] = %v", policy)
	}
	if _, exists := cfg.DNS.NameserverPolicy["9.9.9.9"]; exists {
		t.Fatalf("IP literal must not be in nameserver-policy: %v", cfg.DNS.NameserverPolicy)
	}
	if summary.ExemptProxyEndpoints != 3 || summary.ExemptLocalProxyProcs != 1 || summary.ExemptLLMHosts != 1 {
		t.Fatalf("summary = %+v", summary)
	}
	// Credentials must only live in the config, never leak into status-ish summary.
	if !strings.Contains(string(raw), "password: pass") {
		t.Fatalf("config missing node credentials:\n%s", raw)
	}
}

func TestRenderConfigRejectsUnresolvedLocalProxy(t *testing.T) {
	cases := []struct {
		name string
		in   ConfigInput
		code string
	}{
		{
			name: "unresolved local proxy",
			in:   ConfigInput{Pool: []ProxyEndpoint{{ID: "a", URL: "http://127.0.0.1:7897"}}, ActiveID: "a"},
			code: CodeLocalProxyProcessUnresolved,
		},
		{
			name: "invalid scheme",
			in:   ConfigInput{Pool: []ProxyEndpoint{{ID: "a", URL: "ftp://x:1"}}, ActiveID: "a"},
			code: CodeMihomoInvalid,
		},
		{
			name: "active missing",
			in: ConfigInput{
				Pool:     []ProxyEndpoint{{ID: "a", URL: "http://1.2.3.4:8080"}},
				ActiveID: "missing",
			},
			code: CodeNoUpstreamProxy,
		},
		{
			name: "empty pool",
			in:   ConfigInput{},
			code: CodeNoUpstreamProxy,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := RenderConfig(tc.in)
			if err == nil {
				t.Fatal("expected error")
			}
			var te *Error
			if !errors.As(err, &te) || te.Code != tc.code {
				t.Fatalf("err = %v, want code %s", err, tc.code)
			}
		})
	}
}

func TestRenderConfigDefaultsAndIPv6Literal(t *testing.T) {
	in := ConfigInput{
		ControllerAddr: "127.0.0.1:1",
		Secret:         "x",
		DNSListenAddr:  "127.0.0.1:2",
		Pool: []ProxyEndpoint{
			{ID: "v6", URL: "http://[2001:db8::1]:8080"},
		},
		ActiveID: "v6",
	}
	raw, _, err := RenderConfig(in)
	if err != nil {
		t.Fatalf("RenderConfig: %v", err)
	}
	var cfg testConfig
	if err := yaml.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Tun.Stack != "system" {
		t.Fatalf("default stack = %q", cfg.Tun.Stack)
	}
	if strings.Join(cfg.DNS.Nameserver, ",") != strings.Join(DefaultProxyDNS, ",") {
		t.Fatalf("default nameserver = %v", cfg.DNS.Nameserver)
	}
	joined := strings.Join(cfg.Rules, "\n")
	if !strings.Contains(joined, "IP-CIDR6,2001:db8::1/128,DIRECT,no-resolve") {
		t.Fatalf("missing IPv6 literal DIRECT rule:\n%s", joined)
	}
	if _, exists := cfg.DNS.NameserverPolicy["2001:db8::1"]; exists {
		t.Fatalf("IPv6 literal must not enter nameserver-policy: %v", cfg.DNS.NameserverPolicy)
	}
	// An IPv6 loopback upstream without a resolved process must fail closed.
	_, _, err = RenderConfig(ConfigInput{
		ControllerAddr: "127.0.0.1:1", Secret: "x", DNSListenAddr: "127.0.0.1:2",
		Pool: []ProxyEndpoint{{ID: "lo", URL: "http://[::1]:8080"}}, ActiveID: "lo",
	})
	if CodeOf(err) != CodeLocalProxyProcessUnresolved {
		t.Fatalf("IPv6 loopback err = %v, want %s", err, CodeLocalProxyProcessUnresolved)
	}
}

func TestNodeNameAndHostFromURL(t *testing.T) {
	if got := NodeName("proxy-12/ab c"); got != "ctfp-proxy-12_ab_c" {
		t.Fatalf("NodeName = %q", got)
	}
	if got := NodeName("simple.ID-1_x"); got != "ctfp-simple.ID-1_x" {
		t.Fatalf("NodeName = %q", got)
	}
	for _, raw := range []string{"https://api.openai.com/v1", "http://[2001:db8::1]:8080/x", "  https://EXAMPLE.com/  "} {
		host, err := HostFromURL(raw)
		if err != nil || host == "" {
			t.Fatalf("HostFromURL(%q) = %q, %v", raw, host, err)
		}
	}
	if host, _ := HostFromURL("https://api.openai.com/v1"); host != "api.openai.com" {
		t.Fatalf("host = %q", host)
	}
	for _, raw := range []string{"", "ftp://x/y", "not a url", "https:///path"} {
		if _, err := HostFromURL(raw); err == nil {
			t.Errorf("HostFromURL(%q) expected error", raw)
		}
	}
	if !IsLoopbackHost("localhost") || !IsLoopbackHost("127.0.0.1") || !IsLoopbackHost("::1") || IsLoopbackHost("1.2.3.4") {
		t.Fatal("IsLoopbackHost classification wrong")
	}
}

func TestWriteConfigPrivateAtomic(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "config.yaml")
	if err := WriteConfig(path, []byte("first")); err != nil {
		t.Fatal(err)
	}
	if err := WriteConfig(path, []byte("second")); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "second" {
		t.Fatalf("content = %q err=%v", got, err)
	}
	if runtime.GOOS != "windows" {
		fi, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if perm := fi.Mode().Perm(); perm != 0o600 {
			t.Fatalf("perm = %o, want 600", perm)
		}
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "config.yaml" {
		t.Fatalf("leftover temp files: %v", entries)
	}
}
