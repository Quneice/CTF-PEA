package server

import (
	"encoding/json"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

// 域名型资产也要把解析 IP 带给前端:列表/详情按 IP 建立漏洞与目标的对应关系。
func TestFindingAssetDTOExposesIPForDomainAssets(t *testing.T) {
	port := 443
	assets := map[int64]*db.Asset{
		7: {
			ID: 7, Type: "service", URL: "https://we-cheers.top",
			Domain: "we-cheers.top", IP: "8.145.57.62", Port: &port,
		},
	}
	dtos := findingAssetDTOs([]int64{7}, assets)
	if len(dtos) != 1 {
		t.Fatalf("dtos = %+v, want 1", dtos)
	}
	raw, err := json.Marshal(dtos[0])
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got["ip"] != "8.145.57.62" {
		t.Fatalf("asset dto = %s, want ip=8.145.57.62", raw)
	}
	if got["port"] != float64(443) {
		t.Fatalf("asset dto = %s, want port=443", raw)
	}
}
