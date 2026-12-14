package db

import (
	"database/sql"
	"strconv"
	"testing"
)

func TestDSLNewAssetModelFields(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	task, err := d.CreateTask("asset-dsl", "status-aware filtering", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	ipID, err := store.UpsertIP(UpsertIPReq{IP: "10.0.0.9", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if err := store.UpsertAssetStatus(AssetStatusInput{
		AssetID: ipID, OnlineStatus: "online", ActivityLevel: "medium", ActivityScore: 42.5,
	}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}
	if err := store.EnsureDefaultAssetCategories(0); err != nil {
		t.Fatalf("seed categories: %v", err)
	}
	var catID int64
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='vpn'`).Scan(&catID); err != nil {
		t.Fatalf("load vpn category: %v", err)
	}
	if err := store.SetAssetCategories(ipID, []int64{catID}); err != nil {
		t.Fatalf("set categories: %v", err)
	}
	if _, err := store.UpsertAssetAccessPath(AssetAccessPathInput{
		TaskID: task.ID, Name: "vpn", PathType: "vpn", TargetAssetID: ipID,
		Status: "available", Availability: "available",
	}); err != nil {
		t.Fatalf("upsert path: %v", err)
	}
	if _, err := store.UpsertAssetFoothold(AssetFootholdInput{
		TaskID: task.ID, AssetID: ipID, Mechanism: "cron", Name: "persist", Status: "active",
	}); err != nil {
		t.Fatalf("upsert foothold: %v", err)
	}

	cases := []struct {
		dsl  string
		want bool
	}{
		{"activity_score>=40", true},
		{"activity_score<40", false},
		{"category_id==" + strconv.FormatInt(catID, 10), true},
		{"access_path_status==available", true},
		{"access_path_status==failed", false},
		{"has_foothold==true", true},
		{"has_foothold==false", false},
	}
	for _, tc := range cases {
		hits, err := store.QueryDSL(tc.dsl, "", 0, 50, 0)
		if err != nil {
			t.Fatalf("query %q: %v", tc.dsl, err)
		}
		if got := asset360HasID(hits, ipID); got != tc.want {
			t.Fatalf("query %q returned ip=%v, want %v", tc.dsl, got, tc.want)
		}
	}
}

func TestAssetSearchViewMatchesLegacyDTO(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	ipID, err := store.UpsertIP(UpsertIPReq{
		IP: "10.252.0.9", OS: "linux", Country: "中国", OpenPorts: []PortService{{Port: 22, Service: "ssh"}},
	})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	svcID, err := store.UpsertOtherService(UpsertOtherServiceReq{IP: "10.252.0.9", Port: 22, ServiceName: "ssh"})
	if err != nil {
		t.Fatalf("upsert service: %v", err)
	}
	if err := store.UpsertAssetStatus(AssetStatusInput{AssetID: ipID, OnlineStatus: "online", ActivityLevel: "high"}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}

	assets, err := store.GetByIDs([]int64{ipID, svcID})
	if err != nil || len(assets) != 2 {
		t.Fatalf("get assets: %v %d", err, len(assets))
	}
	for _, a := range assets {
		var typ, detailKind, online, serviceName string
		var domain, ip sql.NullString
		if err := d.QueryRow(`
SELECT type, COALESCE(detail_kind,''), COALESCE(online_status,''), COALESCE(service_name,''),
       domain, ip
FROM v_asset_search WHERE id = ?1`, a.ID).Scan(&typ, &detailKind, &online, &serviceName, &domain, &ip); err != nil {
			t.Fatalf("view row %d: %v", a.ID, err)
		}
		if typ != a.Type || detailKind != a.DetailKind || online != a.OnlineStatus || serviceName != a.ServiceName {
			t.Fatalf("view row %d = %q/%q/%q/%q, dto = %q/%q/%q/%q",
				a.ID, typ, detailKind, online, serviceName, a.Type, a.DetailKind, a.OnlineStatus, a.ServiceName)
		}
		if (domain.String != "" && domain.String != a.Domain) || (ip.String != "" && ip.String != a.IP) {
			t.Fatalf("view host row %d = %q/%q, dto = %q/%q", a.ID, domain.String, ip.String, a.Domain, a.IP)
		}
	}

	var cols int
	if err := d.QueryRow(`
SELECT count(*) FROM pragma_table_info('v_asset_search')
WHERE name IN ('open_ports','auth','params','technologies','detail_kind','online_status','activity_score')`).Scan(&cols); err != nil {
		t.Fatalf("view columns: %v", err)
	}
	if cols != 7 {
		t.Fatalf("view exposes %d/7 expected legacy+projection columns", cols)
	}
}

func TestDSLCompanyNameSearch(t *testing.T) {
	d, store, cs := testSetup(t)
	defer d.Close()

	cid, _, err := cs.UpsertCompany("郑州三晖电气股份有限公司居民用电管理系统", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "http://61.173.156.75:8001", CompanyID: &cid,
	}); err != nil {
		t.Fatal(err)
	}
	for _, dsl := range []string{"company=三晖", "company_name=三晖", "三晖", `company=="郑州三晖电气股份有限公司居民用电管理系统"`} {
		got, err := store.QueryDSL(dsl, "", 0, 20, 0)
		if err != nil {
			t.Fatalf("QueryDSL(%q): %v", dsl, err)
		}
		if len(got) == 0 {
			t.Fatalf("QueryDSL(%q) returned no assets", dsl)
		}
		for _, a := range got {
			if a.CompanyID == nil || *a.CompanyID != cid {
				t.Fatalf("QueryDSL(%q) returned asset outside company: %#v", dsl, a)
			}
		}
	}
	got, err := store.QueryDSL("company!=三晖", "", 0, 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Fatalf("company!=三晖 returned %d assets", len(got))
	}
}
