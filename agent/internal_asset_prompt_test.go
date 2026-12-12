package agent

import (
	"strings"
	"testing"
)

func TestInternalAssetPromptCoverage(t *testing.T) {
	for _, key := range []string{"worker", "auto", "pentest", "recon", "vuln_test", "exploit", "privesc", "lateral"} {
		if got := workerSystem(key, "", "", "", ""); !strings.Contains(got, "内网资产登记规约") {
			t.Fatalf("%s worker prompt missing internal asset block", key)
		}
		if got := chatSystem(key, "", ""); !strings.Contains(got, "内网资产登记规约") {
			t.Fatalf("%s chat prompt missing internal asset block", key)
		}
	}
	if got := workerSystem("cleanup", "", "", "", ""); strings.Contains(got, "内网资产登记规约") {
		t.Fatal("cleanup must not carry the internal asset registration block")
	}
	// 跳板必须登记入口资产,否则资产树无法把内网挂到外网入口下。
	if !strings.Contains(internalAssetRegistrationBlock, "entry_asset_id") {
		t.Fatal("internal asset block must require register_pivot entry_asset_id")
	}
}

func TestPrivateAssetHostInference(t *testing.T) {
	cases := []struct {
		item assetInputItem
		want bool
	}{
		{assetInputItem{IP: "10.1.2.3"}, true},
		{assetInputItem{IP: "172.16.0.9"}, true},
		{assetInputItem{IP: "192.168.1.5"}, true},
		{assetInputItem{URL: "http://127.0.0.1:8080/"}, true},
		{assetInputItem{URL: "http://10.9.8.7:8080/api"}, true},
		{assetInputItem{Domain: "10.9.8.7"}, true},
		{assetInputItem{IP: "8.8.8.8"}, false},
		{assetInputItem{URL: "https://example.com/"}, false},
		{assetInputItem{Domain: "app.example.com"}, false},
	}
	for _, tc := range cases {
		if got := assetInputPrivateHost(tc.item); got != tc.want {
			t.Fatalf("assetInputPrivateHost(%+v) = %v, want %v", tc.item, got, tc.want)
		}
	}
}
