package agent

import (
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestAssetOpsContextRendersAndCaps(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	as := d.Assets()

	task, err := d.CreateTask("asset-ops-context", "render context", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	rootID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "ops-context.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	ipID, err := as.UpsertIP(db.UpsertIPReq{IP: "10.250.0.8", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_, _ = as.DeleteByIDs([]int64{rootID, ipID})
	})
	if err := as.UpsertAssetStatus(db.AssetStatusInput{
		AssetID: ipID, OnlineStatus: "online", ActivityLevel: "high", ActivityScore: 77,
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
	if _, err := as.UpsertAssetAccessPath(db.AssetAccessPathInput{
		TaskID: task.ID, Name: "context-vpn", PathType: "vpn", TargetAssetID: ipID,
		Status: "available", Availability: "available",
	}); err != nil {
		t.Fatalf("upsert path: %v", err)
	}
	if _, err := as.UpsertAssetPrivilege(db.AssetPrivilegeInput{
		TaskID: task.ID, AssetID: ipID, Account: "ctxroot", PrivilegeLevel: "root", Status: "active",
	}); err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}

	block := BuildAssetOpsContext(as, task.ID)
	if !strings.Contains(block, "<asset-ops-context>") {
		t.Fatalf("missing block tag: %s", block)
	}
	if len(block) > assetOpsContextMaxBytes {
		t.Fatalf("block length = %d, cap %d", len(block), assetOpsContextMaxBytes)
	}
	for _, want := range []string{"online", "OA", "context-vpn", "ctxroot"} {
		if !strings.Contains(block, want) {
			t.Fatalf("block missing %q:\n%s", want, block)
		}
	}
	if again := BuildAssetOpsContext(as, task.ID); again != block {
		t.Fatalf("block is not byte-stable")
	}

	summary := BuildAssetSummary(as, task.ID)
	for _, want := range []string{"ip:1", "online:1"} {
		if !strings.Contains(summary, want) {
			t.Fatalf("summary missing %q: %s", want, summary)
		}
	}
	if len(summary) > 500 {
		t.Fatalf("summary length = %d", len(summary))
	}
}
