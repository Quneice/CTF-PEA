package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestEgressEnvEmptyMeansNoChange(t *testing.T) {
	if env := EgressEnv("  "); env != nil {
		t.Fatalf("EgressEnv(blank) = %v, want nil", env)
	}
}

func TestEgressEnvRoutesAllProxiesAndExcludesLoopback(t *testing.T) {
	env := EgressEnv("http://127.0.0.1:4567")
	joined := strings.Join(env, "\n")
	for _, want := range []string{
		"HTTP_PROXY=http://127.0.0.1:4567",
		"HTTPS_PROXY=http://127.0.0.1:4567",
		"ALL_PROXY=http://127.0.0.1:4567",
		"http_proxy=http://127.0.0.1:4567",
		"NO_PROXY=127.0.0.1,localhost,::1",
		"NODE_USE_ENV_PROXY=1",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("EgressEnv missing %q:\n%s", want, joined)
		}
	}
	// CA 变量只由 proxyEnv 在捕获开时按需注入；进程级环境不设，避免全局信任
	// MITM CA。
	for _, banned := range []string{"SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "NODE_EXTRA_CA_CERTS"} {
		if strings.Contains(joined, banned) {
			t.Errorf("EgressEnv must not inject %s:\n%s", banned, joined)
		}
	}
}

// 证明 http.DefaultTransport 上的 client（资产导入/MCP/联网搜索等）会经
// 本地转发器到达全局代理，而不是依赖 http.ProxyFromEnvironment 的进程缓存。
func TestInstallEgressEnvRoutesDefaultTransport(t *testing.T) {
	if _, ok := http.DefaultTransport.(*http.Transport); !ok {
		t.Skip("http.DefaultTransport was replaced by another test")
	}
	oldAddr, _ := egressForwardAddr.Load().(string)
	oldProxy := http.DefaultTransport.(*http.Transport).Proxy
	envKeys := []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY"}
	oldEnv := map[string]string{}
	for _, k := range envKeys {
		if v, ok := os.LookupEnv(k); ok {
			oldEnv[k] = v
		}
	}
	t.Cleanup(func() {
		egressForwardAddr.Store(oldAddr)
		if tr, ok := http.DefaultTransport.(*http.Transport); ok {
			tr.Proxy = oldProxy
		}
		for _, k := range envKeys {
			if v, ok := oldEnv[k]; ok {
				_ = os.Setenv(k, v)
			} else {
				_ = os.Unsetenv(k)
			}
		}
	})

	var hits int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		_, _ = io.WriteString(w, "proxied")
	}))
	defer upstream.Close()

	fp, err := newDynamicForwardProxy(func() string { return upstream.URL })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()

	InstallEgressEnv(fp.Addr())
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://example.test/path")
	if err != nil {
		t.Fatalf("DefaultTransport request through forwarder: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != "proxied" {
		t.Fatalf("status=%d body=%q", resp.StatusCode, body)
	}
	if atomic.LoadInt32(&hits) != 1 {
		t.Fatalf("upstream proxy hits = %d, want 1", hits)
	}
}

func TestEgressProxyURLBypassesLoopbackAndEmptyInstall(t *testing.T) {
	old, _ := egressForwardAddr.Load().(string)
	t.Cleanup(func() { egressForwardAddr.Store(old) })

	egressForwardAddr.Store("")
	if got := EgressProxyURL("example.com:443"); got != nil {
		t.Fatalf("no install should be nil, got %v", got)
	}

	egressForwardAddr.Store("http://127.0.0.1:4567")
	for _, host := range []string{"127.0.0.1:80", "localhost:8080", "[::1]:443", "127.0.0.1"} {
		if got := EgressProxyURL(host); got != nil {
			t.Errorf("loopback %q must bypass proxy, got %v", host, got)
		}
	}
	got := EgressProxyURL("example.com:443")
	if got == nil || got.String() != "http://127.0.0.1:4567" {
		t.Fatalf("external target proxy = %v", got)
	}
	if got := isLoopbackTarget("localhost."); got {
		t.Fatal("localhost. is not treated as loopback; keep behavior explicit")
	}
}
