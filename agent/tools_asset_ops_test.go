package agent

import (
	"encoding/json"
	"fmt"
	"strings"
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

func TestAssetOpsWriteToolsPersist(t *testing.T) {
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
		"upsert_asset_status", "set_asset_category", "record_dns_record", "record_access_path",
		"update_access_path_status", "record_asset_credential", "record_credential_usage",
		"upsert_asset_privilege", "upsert_asset_foothold", "record_attack_step",
		"record_asset_intel", "link_asset_relation",
	} {
		if !names[want] {
			t.Fatalf("WorkerTools missing %s", want)
		}
	}

	task, err := d.CreateTask("asset-ops-write-tools", "write tools", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "ops-write.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	ts.SetTaskID(task.ID)
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_, _ = as.DeleteByIDs([]int64{assetID})
	})

	pathRaw := callReadJSON(t, ts.recordAccessPathTool(), fmt.Sprintf(
		`{"name":"tool-path","path_type":"vpn","target_asset_id":%d,"status":"available","availability":"available"}`, assetID))
	pathID := jsonID(t, pathRaw)
	var pathTask int64
	var pathStatus string
	if err := d.QueryRow(`SELECT task_id, status FROM asset_access_paths WHERE id=?1`, pathID).
		Scan(&pathTask, &pathStatus); err != nil {
		t.Fatalf("load access path: %v", err)
	}
	if pathTask != task.ID || pathStatus != "available" {
		t.Fatalf("access path = task %d status %q", pathTask, pathStatus)
	}

	privRaw := callReadJSON(t, ts.upsertAssetPrivilegeTool(), fmt.Sprintf(
		`{"asset_id":%d,"account":"toolroot","privilege_level":"root","status":"active"}`, assetID))
	privID := jsonID(t, privRaw)
	var privTask int64
	var privAccount string
	if err := d.QueryRow(`SELECT task_id, account FROM asset_privileges WHERE id=?1`, privID).
		Scan(&privTask, &privAccount); err != nil {
		t.Fatalf("load privilege: %v", err)
	}
	if privTask != task.ID || privAccount != "toolroot" {
		t.Fatalf("privilege = task %d account %q", privTask, privAccount)
	}

	stepRaw := callReadJSON(t, ts.recordAttackStepTool(), fmt.Sprintf(
		`{"step_type":"lateral_move","title":"tool step","target_asset_id":%d,"access_path_id":%d}`, assetID, pathID))
	stepID := jsonID(t, stepRaw)
	var stepTask int64
	if err := d.QueryRow(`SELECT task_id FROM asset_attack_steps WHERE id=?1`, stepID).Scan(&stepTask); err != nil {
		t.Fatalf("load attack step: %v", err)
	}
	if stepTask != task.ID {
		t.Fatalf("attack step task = %d", stepTask)
	}

	callReadJSON(t, ts.updateAccessPathStatusTool(), fmt.Sprintf(
		`{"access_path_id":%d,"status":"in_use","availability":"available","reason":"tool test","source":"agent"}`, pathID))
	if err := d.QueryRow(`SELECT status FROM asset_access_paths WHERE id=?1`, pathID).Scan(&pathStatus); err != nil {
		t.Fatalf("reload path: %v", err)
	}
	if pathStatus != "in_use" {
		t.Fatalf("path status = %q", pathStatus)
	}
	var events int
	if err := d.QueryRow(`SELECT count(*) FROM asset_access_path_events WHERE access_path_id=?1`, pathID).Scan(&events); err != nil {
		t.Fatalf("count path events: %v", err)
	}
	if events != 1 {
		t.Fatalf("path events = %d, want 1", events)
	}
}

func jsonID(t *testing.T, v any) int64 {
	t.Helper()
	m, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("result = %T %v", v, v)
	}
	f, ok := m["id"].(float64)
	if !ok || f <= 0 {
		t.Fatalf("result id = %v", m["id"])
	}
	return int64(f)
}

func TestRecordAssetIntelToolTypeEnum(t *testing.T) {
	ts := NewToolSet(nil, "")
	raw, err := json.Marshal(ts.recordAssetIntelTool().InputSchema())
	if err != nil {
		t.Fatal(err)
	}
	schema := string(raw)
	for _, want := range []string{"api_key", "cloud_key", "user_record", "company", "phone"} {
		if !strings.Contains(schema, `"`+want+`"`) {
			t.Fatalf("schema missing intel type %q: %s", want, schema)
		}
	}
	readSchema, _ := json.Marshal(ts.listAssetIntelTool().InputSchema())
	if !strings.Contains(string(readSchema), `"intel_type"`) || !strings.Contains(string(readSchema), `"query"`) {
		t.Fatalf("read schema missing filters: %s", readSchema)
	}
}

func TestListAssetsHintsWhenGlobalAssetsNotShared(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	as := d.Assets()
	cs := d.Companies()
	cid, _, err := cs.UpsertCompany("郑州三晖电气股份有限公司居民用电管理系统", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{
		URL: "http://61.173.156.75:8001", CompanyID: &cid,
	}); err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("company-lookup", "hint test", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	ts := NewToolSet(nil, "")
	ts.SetAssetStore(as, cs)
	ts.taskID = task.ID

	out, ok := callReadJSON(t, ts.listAssets(), `{"dsl":"三晖"}`).(map[string]any)
	if !ok {
		t.Fatal("unexpected result shape")
	}
	if n, _ := out["count"].(float64); n != 0 {
		t.Fatalf("isolated task should not see global assets: %#v", out)
	}
	hint, _ := out["hint"].(string)
	if !strings.Contains(hint, "共享全局资产") {
		t.Fatalf("missing sharing hint: %#v", out)
	}

	// 公司名可以跨任务查到（只给名称/资产数，不泄露资产明细）。
	companiesOut, ok := callReadJSON(t, ts.listCompanies(), `{"search":"三晖"}`).(map[string]any)
	if !ok {
		t.Fatal("unexpected companies result shape")
	}
	companies, _ := companiesOut["companies"].([]any)
	if len(companies) != 1 {
		t.Fatalf("global company search = %#v", companiesOut)
	}
	found := companies[0].(map[string]any)
	if found["id"] != float64(cid) || found["visible"] != false {
		t.Fatalf("global company match = %#v", found)
	}
	if n, _ := found["asset_count"].(float64); n == 0 {
		t.Fatalf("global company asset_count = %#v", found)
	}
	if ch, _ := companiesOut["hint"].(string); !strings.Contains(ch, "未共享") {
		t.Fatalf("global search hint = %#v", companiesOut)
	}
	// 不传 search 也应能看到全局公司名称（visible=false）。
	allOut, _ := callReadJSON(t, ts.listCompanies(), `{}`).(map[string]any)
	all, _ := allOut["companies"].([]any)
	foundInAll := false
	for _, c := range all {
		row, _ := c.(map[string]any)
		if row["id"] == float64(cid) {
			foundInAll = true
			if row["visible"] != false {
				t.Fatalf("unshared company should be visible=false: %#v", row)
			}
		}
	}
	if !foundInAll {
		t.Fatalf("unshared company missing from default list: %#v", allOut)
	}

	if _, err := d.Exec(`UPDATE tasks SET share_global_assets=1 WHERE id=?1`, task.ID); err != nil {
		t.Fatal(err)
	}
	out, ok = callReadJSON(t, ts.listAssets(), `{"dsl":"三晖"}`).(map[string]any)
	if !ok {
		t.Fatal("unexpected result shape")
	}
	if n, _ := out["count"].(float64); n == 0 {
		t.Fatalf("shared task should see company assets: %#v", out)
	}
	if _, exists := out["hint"]; exists {
		t.Fatalf("unexpected hint on shared task: %#v", out)
	}
}
