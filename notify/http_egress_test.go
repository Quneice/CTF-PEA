package notify

import (
	"net/http"
	"testing"
)

func TestEnvProxyLiveFollowsEnvironmentAndBypassesLoopback(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7897")

	external, _ := http.NewRequest(http.MethodGet, "https://example.com/hook", nil)
	u, err := envProxyLive(external)
	if err != nil || u == nil || u.Host != "127.0.0.1:7897" {
		t.Fatalf("external proxy = %v err=%v", u, err)
	}

	local, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1:25/", nil)
	if u, err := envProxyLive(local); err != nil || u != nil {
		t.Fatalf("loopback target proxy = %v err=%v, want direct", u, err)
	}
}

func TestBlockInternalDialAllowsConfiguredProxyAddress(t *testing.T) {
	t.Setenv(AllowLocalTargetsEnv, "") // 关掉测试包的全局逃生口
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7897")
	if err := blockInternalDial("tcp", "127.0.0.1:7897", nil); err != nil {
		t.Fatalf("configured proxy address was blocked: %v", err)
	}
	if err := blockInternalDial("tcp", "127.0.0.1:25", nil); err == nil {
		t.Fatal("direct loopback target should stay blocked")
	}
}
