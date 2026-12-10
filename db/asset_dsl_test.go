package db

import (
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
