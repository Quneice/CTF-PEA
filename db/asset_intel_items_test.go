package db

import (
	"path/filepath"
	"testing"
)

func TestRecordGlobalIntelItemNormalizesTypeAndValue(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()

	id1, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "phone_number", Title: "客服电话", Value: "13812345678", Source: "test",
	})
	if err != nil {
		t.Fatal(err)
	}
	id2, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "Phone", Title: "另一个标题", Value: "13812345678", Source: "test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if id1 != id2 {
		t.Fatalf("same normalized value should dedupe: %d != %d", id1, id2)
	}
	var typ string
	if err := d.QueryRow(`SELECT intel_type FROM asset_intel_items WHERE id=?1`, id1).Scan(&typ); err != nil {
		t.Fatal(err)
	}
	if typ != "phone" {
		t.Fatalf("intel_type = %q, want phone", typ)
	}

	if _, err := as.RecordAssetIntelItem(AssetIntelItemInput{Title: "x", Value: "y"}); err == nil {
		t.Fatal("scoped record without task/company should fail")
	}
	if _, err := as.RecordGlobalIntelItem(AssetIntelItemInput{Title: "x", Value: "y"}); err != nil {
		t.Fatalf("global record should succeed: %v", err)
	}
}

func TestListIntelItemsFiltersAndCounts(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	if _, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "phone", Title: "电话", Value: "13812345678", Source: "traffic_scan",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "email", Title: "邮箱", Value: "security@acme.cn", Source: "traffic_scan",
	}); err != nil {
		t.Fatal(err)
	}

	rows, err := as.ListAssetOpsRows("intel_items", AssetOpsFilter{IntelType: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["intel_type"] != "phone" {
		t.Fatalf("phone filter = %#v", rows)
	}
	rows, err = as.ListAssetOpsRows("intel_items", AssetOpsFilter{Query: "acme"})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["intel_type"] != "email" {
		t.Fatalf("query filter = %#v", rows)
	}

	counts, err := as.IntelTypeCounts(AssetOpsFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if counts["phone"] != 1 || counts["email"] != 1 {
		t.Fatalf("counts = %#v", counts)
	}
}

func TestUpdateAssetIntelItemStatus(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	id, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "api_key", Title: "key", Value: "sk_live_1234567890abcdef", Source: "test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.UpdateAssetIntelItemStatus(id, "confirmed"); err != nil {
		t.Fatal(err)
	}
	var status string
	if err := d.QueryRow(`SELECT status FROM asset_intel_items WHERE id=?1`, id).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "confirmed" {
		t.Fatalf("status = %q", status)
	}
	if err := as.UpdateAssetIntelItemStatus(id, "bogus"); err == nil {
		t.Fatal("invalid status accepted")
	}
	if err := as.UpdateAssetIntelItemStatus(id+999, "confirmed"); err == nil {
		t.Fatal("missing item accepted")
	}
}

func TestCompanyIDForHostAndIngestedJobs(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	cid, _, err := d.Companies().UpsertCompany("Acme", "")
	if err != nil {
		t.Fatal(err)
	}
	assetID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://acme.example.cn", CompanyID: &cid,
	})
	if err != nil {
		t.Fatal(err)
	}
	gotCompany, gotAsset := as.ResolveHost("acme.example.cn")
	if gotCompany != cid || gotAsset != assetID {
		t.Fatalf("ResolveHost = %d,%d want %d,%d", gotCompany, gotAsset, cid, assetID)
	}
	if got := as.CompanyIDForHost("acme.example.cn"); got != cid {
		t.Fatalf("CompanyIDForHost = %d, want %d", got, cid)
	}
	if got := as.CompanyIDForHost("unknown.invalid"); got != 0 {
		t.Fatalf("unknown host = %d", got)
	}
	// 后缀伪装：https://acme.test.evil.com 不能被 acme.test 认领。
	other, _, err := d.Companies().UpsertCompany("Evil", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://acme.test.evil.com", CompanyID: &other,
	}); err != nil {
		t.Fatal(err)
	}
	if got := as.CompanyIDForHost("acme.test"); got != 0 {
		t.Fatalf("suffix-spoof host matched company %d", got)
	}

	ok, err := as.HasIntelJob("job-1")
	if err != nil || ok {
		t.Fatalf("HasIntelJob before mark = %v, %v", ok, err)
	}
	if err := as.MarkIntelJob("job-1"); err != nil {
		t.Fatal(err)
	}
	if err := as.MarkIntelJob("job-1"); err != nil {
		t.Fatalf("idempotent mark: %v", err)
	}
	ok, err = as.HasIntelJob("job-1")
	if err != nil || !ok {
		t.Fatalf("HasIntelJob after mark = %v, %v", ok, err)
	}
}

func TestDedupePreservesManualStatus(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	id, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "email", Title: "first", Value: "security@acme.cn", Source: "traffic_scan",
		Status: "suspected", Confidence: 0.9,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.UpdateAssetIntelItemStatus(id, "confirmed"); err != nil {
		t.Fatal(err)
	}
	id2, err := as.RecordGlobalIntelItem(AssetIntelItemInput{
		IntelType: "email", Title: "second", Value: "security@acme.cn", Source: "traffic_scan",
		Status: "suspected", Confidence: 0.5,
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id {
		t.Fatalf("dedupe id mismatch: %d != %d", id2, id)
	}
	var status string
	var confidence float64
	if err := d.QueryRow(`SELECT status, confidence FROM asset_intel_items WHERE id=?1`, id).Scan(&status, &confidence); err != nil {
		t.Fatal(err)
	}
	if status != "confirmed" {
		t.Fatalf("manual status overwritten: %q", status)
	}
	if confidence < 0.9 {
		t.Fatalf("confidence downgraded: %v", confidence)
	}
}

func TestLegacyIntelTypeNormalizedOnOpen(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "legacy-intel.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO asset_intel_items(intel_type,title,value,normalized_value,status)
VALUES('company_info','legacy','星河有限公司','星河有限公司','suspected')`); err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	d2, err := Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer d2.Close()
	var typ string
	if err := d2.QueryRow(`SELECT intel_type FROM asset_intel_items WHERE title='legacy'`).Scan(&typ); err != nil {
		t.Fatal(err)
	}
	if typ != "company" {
		t.Fatalf("legacy intel_type = %q, want company", typ)
	}
}
