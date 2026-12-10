package db

import "testing"

func TestRecordAssetProbeWritesStatusAndExtra(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	status := 200
	id, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://probe.example.com", StatusCode: &status,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.RecordAssetProbe(id, AssetProbeInfo{
		Status: "alive", Target: "https://probe.example.com", Method: "http",
		StatusCode: 204, LatencyMS: 37, At: "2026-12-10T07:00:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	assets, err := as.GetByIDs([]int64{id})
	if err != nil || len(assets) != 1 {
		t.Fatalf("get asset: %v len=%d", err, len(assets))
	}
	a := assets[0]
	if a.AssetStatus != "alive" {
		t.Fatalf("asset_status = %q", a.AssetStatus)
	}
	if a.StatusCode == nil || *a.StatusCode != 204 {
		t.Fatalf("status_code = %v", a.StatusCode)
	}
	probe, ok := a.Extra["probe"].(map[string]any)
	if !ok {
		t.Fatalf("extra.probe missing: %#v", a.Extra)
	}
	if probe["status"] != "alive" || probe["method"] != "http" || probe["target"] != "https://probe.example.com" {
		t.Fatalf("probe = %#v", probe)
	}

	if err := as.RecordAssetProbe(id, AssetProbeInfo{
		Status: "offline", Target: "https://probe.example.com", Method: "http",
		Error: "dial tcp: connection refused", At: "2026-12-10T07:01:00Z",
	}); err != nil {
		t.Fatal(err)
	}
	assets, _ = as.GetByIDs([]int64{id})
	if assets[0].AssetStatus != "offline" {
		t.Fatalf("offline status = %q", assets[0].AssetStatus)
	}
	if err := as.RecordAssetProbe(id, AssetProbeInfo{Status: "zombie"}); err == nil {
		t.Fatal("invalid probe status should fail")
	}
}

func TestRecordAssetProbeKeepsManualExtra(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	id, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL:   "https://extra.example.com",
		Extra: map[string]any{"jarm": "abc", "nested": map[string]any{"k": "v"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.RecordAssetProbe(id, AssetProbeInfo{Status: "alive", Method: "http"}); err != nil {
		t.Fatal(err)
	}
	assets, _ := as.GetByIDs([]int64{id})
	if assets[0].Extra["jarm"] != "abc" {
		t.Fatalf("extra lost: %#v", assets[0].Extra)
	}
	if _, ok := assets[0].Extra["probe"]; !ok {
		t.Fatalf("probe not written: %#v", assets[0].Extra)
	}
}

func TestRecordAssetProbesBatch(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	id1, err := as.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://batch1.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	id2, err := as.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://batch2.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.RecordAssetProbes([]AssetProbeResult{
		{ID: id1, Info: AssetProbeInfo{Status: "alive", Method: "http"}},
		{ID: id2, Info: AssetProbeInfo{Status: "offline", Method: "dns", Error: "nxdomain"}},
	}); err != nil {
		t.Fatal(err)
	}
	assets, err := as.GetByIDs([]int64{id1, id2})
	if err != nil {
		t.Fatal(err)
	}
	got := map[int64]string{}
	for _, a := range assets {
		got[a.ID] = a.AssetStatus
	}
	if got[id1] != "alive" || got[id2] != "offline" {
		t.Fatalf("status = %#v", got)
	}
}
