package agent

import (
	"fmt"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestListAssetsIncludesOpsSummary(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	as := d.Assets()

	ipID, err := as.UpsertIP(db.UpsertIPReq{IP: "10.244.99.12"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	t.Cleanup(func() {
		_, _ = d.Exec(`DELETE FROM assets WHERE id = ?1 OR ip = '10.244.99.12'`, ipID)
		_, _ = d.Exec(`DELETE FROM asset_credentials WHERE account = 'opsroot'`)
	})
	if err := as.UpsertAssetStatus(db.AssetStatusInput{
		AssetID: ipID, OnlineStatus: "online", ActivityLevel: "high", ActivityScore: 55,
	}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}
	if err := as.EnsureDefaultAssetCategories(0); err != nil {
		t.Fatalf("seed categories: %v", err)
	}
	var catID int64
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='oa'`).Scan(&catID); err != nil {
		t.Fatalf("load oa category: %v", err)
	}
	if err := as.SetAssetCategories(ipID, []int64{catID}); err != nil {
		t.Fatalf("set categories: %v", err)
	}
	task, err := d.CreateTask("agent-ops-summary", "list assets", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	t.Cleanup(func() { _ = d.DeleteTask(task.ID) })
	if _, err := as.UpsertAssetPrivilege(db.AssetPrivilegeInput{
		TaskID: task.ID, AssetID: ipID, Account: "root", PrivilegeLevel: "root", Status: "active",
	}); err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}

	ts := NewToolSet(nil, "")
	ts.SetAssetStore(as, d.Companies())
	got := callReadJSON(t, ts.listAssets(), fmt.Sprintf(`{"id":%d}`, ipID))
	out, ok := got.(map[string]any)
	if !ok {
		t.Fatalf("list_assets result = %T %v", got, got)
	}
	assets, ok := out["assets"].([]any)
	if !ok || len(assets) != 1 {
		t.Fatalf("assets = %v", out["assets"])
	}
	item, ok := assets[0].(map[string]any)
	if !ok {
		t.Fatalf("asset = %T", assets[0])
	}
	if item["ip"] != "10.244.99.12" {
		t.Fatalf("legacy ip field = %v", item["ip"])
	}
	if item["online_status"] != "online" || item["activity_level"] != "high" {
		t.Fatalf("status fields = %v/%v", item["online_status"], item["activity_level"])
	}
	if item["activity_score"] != float64(55) {
		t.Fatalf("activity_score = %v", item["activity_score"])
	}
	if item["primary_category_id"] != float64(catID) {
		t.Fatalf("primary_category_id = %v, want %d", item["primary_category_id"], catID)
	}
	countValue := func(v any) int {
		if f, ok := v.(float64); ok {
			return int(f)
		}
		return 0
	}
	if countValue(item["privilege_count"]) != 1 ||
		countValue(item["foothold_count"]) != 0 ||
		countValue(item["access_path_count"]) != 0 {
		t.Fatalf("ops counts = %v/%v/%v",
			item["privilege_count"], item["foothold_count"], item["access_path_count"])
	}

	// insert_assets.auth keeps its old shape and now also fills the credential vault.
	outInsert := callInsertAssets(t, ts, map[string]any{
		"assets": []any{
			map[string]any{
				"type":         "service",
				"ip":           "10.244.99.12",
				"port":         2222,
				"service_name": "ssh",
				"auth": []any{
					map[string]any{"type": "password", "username": "opsroot", "password": "ops-secret"},
				},
			},
		},
	})
	if errs, _ := outInsert["errors"].([]any); len(errs) > 0 {
		t.Fatalf("insert_assets errors: %v", errs)
	}
	results, _ := outInsert["results"].([]any)
	if len(results) != 1 {
		t.Fatalf("insert results = %v", outInsert["results"])
	}
	var account, secret, source string
	if err := d.QueryRow(`
SELECT account, secret_value, source FROM asset_credentials
WHERE account='opsroot' AND deleted_at IS NULL
ORDER BY id DESC LIMIT 1`).Scan(&account, &secret, &source); err != nil {
		t.Fatalf("load credential: %v", err)
	}
	if account != "opsroot" || secret != "ops-secret" || source != "insert_assets" {
		t.Fatalf("credential = %q/%q/%q", account, secret, source)
	}
}
