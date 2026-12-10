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

func TestAssetOpsReadToolsRegistered(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	as := d.Assets()

	ts := NewToolSet(nil, "")
	ts.SetAssetStore(as, d.Companies())
	names := map[string]bool{}
	for _, tool := range ts.WorkerTools() {
		names[tool.Name()] = true
	}
	for _, want := range []string{
		"get_asset_360", "list_asset_status", "list_status_events", "list_asset_categories",
		"list_access_paths", "list_access_path_events", "list_asset_credentials",
		"list_asset_privileges", "list_asset_footholds", "list_attack_steps", "list_asset_intel",
	} {
		if !names[want] {
			t.Fatalf("WorkerTools missing %s", want)
		}
	}

	task, err := d.CreateTask("asset-ops-tools", "read tools", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "ops-tools.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_, _ = as.DeleteByIDs([]int64{assetID})
	})
	if err := as.UpsertAssetStatus(db.AssetStatusInput{
		AssetID: assetID, OnlineStatus: "online", ActivityLevel: "high", ActivityScore: 66,
	}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}
	if _, err := as.UpsertAssetAccessPath(db.AssetAccessPathInput{
		TaskID: task.ID, Name: "ops-tools-path", PathType: "vpn", TargetAssetID: assetID,
		Status: "available", Availability: "available",
	}); err != nil {
		t.Fatalf("upsert path: %v", err)
	}

	paths := callReadJSON(t, ts.listAccessPathsTool(), fmt.Sprintf(`{"task_id":%d}`, task.ID))
	pathsOut, ok := paths.(map[string]any)
	if !ok {
		t.Fatalf("list_access_paths result = %T", paths)
	}
	rows, _ := pathsOut["access_paths"].([]any)
	if len(rows) != 1 {
		t.Fatalf("access_paths = %v", pathsOut["access_paths"])
	}
	if row, _ := rows[0].(map[string]any); row["name"] != "ops-tools-path" {
		t.Fatalf("access path row = %v", rows[0])
	}

	got := callReadJSON(t, ts.getAsset360Tool(), fmt.Sprintf(`{"id":%d}`, assetID))
	view, ok := got.(map[string]any)
	if !ok {
		t.Fatalf("get_asset_360 result = %T", got)
	}
	asset, _ := view["asset"].(map[string]any)
	if asset == nil || asset["id"] != float64(assetID) {
		t.Fatalf("360 asset = %v", view["asset"])
	}
	status, _ := view["status"].(map[string]any)
	if status == nil || status["online_status"] != "online" {
		t.Fatalf("360 status = %v", view["status"])
	}
}
