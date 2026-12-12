package db

import "testing"

func hostAssetID(t *testing.T, d *DB, typ, ident string) int64 {
	t.Helper()
	var id int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE type=?1 AND (ip=?2 OR domain=?2) LIMIT 1`, typ, ident).Scan(&id); err != nil {
		t.Fatalf("find %s %s: %v", typ, ident, err)
	}
	return id
}

func assetOnlineStatus(t *testing.T, d *DB, id int64) (string, string) {
	t.Helper()
	var online, legacy string
	if err := d.QueryRow(`SELECT COALESCE(online_status,''), COALESCE(asset_status,'') FROM assets WHERE id=?1`, id).
		Scan(&online, &legacy); err != nil {
		t.Fatalf("load status %d: %v", id, err)
	}
	return online, legacy
}

// A live service proves its host is reachable: an IP/subdomain/root that was
// probed offline must not stay offline while a child service keeps responding.
func TestProbeServiceAliveReconcilesHostAncestors(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://app.recon.example.com/login", IP: "10.20.30.40",
	})
	if err != nil {
		t.Fatal(err)
	}
	ipID := hostAssetID(t, d, "ip", "10.20.30.40")
	subID := hostAssetID(t, d, "subdomain", "app.recon.example.com")
	rootID := hostAssetID(t, d, "root_domain", "example.com")

	for _, id := range []int64{ipID, subID, rootID} {
		if err := as.RecordAssetProbe(id, AssetProbeInfo{Status: "offline", Method: "dns", At: "2026-12-10T08:00:00Z"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := as.RecordAssetProbe(svcID, AssetProbeInfo{Status: "alive", Method: "http", At: "2026-12-10T08:01:00Z"}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{ipID, subID, rootID} {
		online, legacy := assetOnlineStatus(t, d, id)
		if online != "online" || legacy != "alive" {
			t.Fatalf("host %d after live child = %q/%q, want online/alive", id, online, legacy)
		}
	}
}

// Probing the host itself offline while a child service is online must keep
// the host online instead of overwriting it.
func TestProbeHostOfflineKeepsOnlineChild(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "http://10.20.30.41:8443", IP: "10.20.30.41",
	})
	if err != nil {
		t.Fatal(err)
	}
	ipID := hostAssetID(t, d, "ip", "10.20.30.41")

	if err := as.RecordAssetProbe(svcID, AssetProbeInfo{Status: "alive", Method: "http", At: "2026-12-10T08:01:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := as.RecordAssetProbe(ipID, AssetProbeInfo{Status: "offline", Method: "tcp", At: "2026-12-10T08:02:00Z"}); err != nil {
		t.Fatal(err)
	}
	online, legacy := assetOnlineStatus(t, d, ipID)
	if online != "online" || legacy != "alive" {
		t.Fatalf("ip after offline probe with live child = %q/%q, want online/alive", online, legacy)
	}
}

// Existing databases can contain the old inconsistency: a host marked offline
// while one of its services is online. The startup sweep repairs them.
func TestReconcileProbeHostsRepairsHistoricalRows(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "http://10.20.30.43:7000", IP: "10.20.30.43",
	})
	if err != nil {
		t.Fatal(err)
	}
	ipID := hostAssetID(t, d, "ip", "10.20.30.43")
	if err := as.SetAssetStatus(AssetStatusInput{AssetID: ipID, OnlineStatus: "offline"}); err != nil {
		t.Fatal(err)
	}
	if err := as.SetAssetStatus(AssetStatusInput{AssetID: svcID, OnlineStatus: "online"}); err != nil {
		t.Fatal(err)
	}
	n, err := as.ReconcileProbeHosts()
	if err != nil {
		t.Fatal(err)
	}
	if n == 0 {
		t.Fatal("expected at least one host to be reconciled")
	}
	online, legacy := assetOnlineStatus(t, d, ipID)
	if online != "online" || legacy != "alive" {
		t.Fatalf("historical host = %q/%q, want online/alive", online, legacy)
	}
}

// When the last online child disappears, the host falls back to its own probe
// evidence: an offline host probe becomes offline again.
func TestProbeChildOfflineRestoresHostOffline(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "http://10.20.30.42:9000", IP: "10.20.30.42",
	})
	if err != nil {
		t.Fatal(err)
	}
	ipID := hostAssetID(t, d, "ip", "10.20.30.42")

	if err := as.RecordAssetProbe(ipID, AssetProbeInfo{Status: "offline", Method: "tcp", At: "2026-12-10T08:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := as.RecordAssetProbe(svcID, AssetProbeInfo{Status: "alive", Method: "http", At: "2026-12-10T08:01:00Z"}); err != nil {
		t.Fatal(err)
	}
	if online, _ := assetOnlineStatus(t, d, ipID); online != "online" {
		t.Fatalf("ip after live child = %q, want online", online)
	}
	if err := as.RecordAssetProbe(svcID, AssetProbeInfo{Status: "offline", Method: "http", At: "2026-12-10T08:02:00Z"}); err != nil {
		t.Fatal(err)
	}
	online, legacy := assetOnlineStatus(t, d, ipID)
	if online != "offline" || legacy != "offline" {
		t.Fatalf("ip after child offline = %q/%q, want offline/offline", online, legacy)
	}
}
