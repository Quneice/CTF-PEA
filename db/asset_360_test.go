package db

import (
	"context"
	"strings"
	"testing"
)

func asset360HasID(assets []*Asset, id int64) bool {
	for _, a := range assets {
		if a.ID == id {
			return true
		}
	}
	return false
}

func TestAsset360AssemblesAndDSLFields(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	task, err := d.CreateTask("asset-360", "assemble one asset", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}

	rootID, err := store.UpsertRootDomain(UpsertRootDomainReq{Domain: "example.test", ICP: "ICP-360", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	ipID, err := store.UpsertIP(UpsertIPReq{IP: "10.0.0.5", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	svcID, err := store.UpsertOtherService(UpsertOtherServiceReq{
		IP: "10.0.0.5", Port: 22, ServiceName: "ssh", TaskID: task.ID,
	})
	if err != nil {
		t.Fatalf("upsert service: %v", err)
	}

	// Detail tables are populated by the migration backfills; the upsert
	// dual-write lands in Task 10.
	ctx := context.Background()
	if _, err := d.BackfillAssetModelV2(ctx, 50); err != nil {
		t.Fatalf("backfill details: %v", err)
	}
	if _, err := d.BackfillAssetServices(ctx, 50); err != nil {
		t.Fatalf("backfill services: %v", err)
	}

	if err := store.UpsertAssetStatus(AssetStatusInput{
		AssetID: ipID, OnlineStatus: "online", ActivityLevel: "high",
		ActivityScore: 87.5, CheckMethod: "tcp", ResponseTimeMS: 12,
	}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}

	if err := store.EnsureDefaultAssetCategories(0); err != nil {
		t.Fatalf("seed categories: %v", err)
	}
	var catID int64
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='oa'`).Scan(&catID); err != nil {
		t.Fatalf("load oa category: %v", err)
	}
	if err := store.SetAssetCategories(ipID, []int64{catID}); err != nil {
		t.Fatalf("set categories: %v", err)
	}

	pathID, err := store.UpsertAssetAccessPath(AssetAccessPathInput{
		TaskID: task.ID, Name: "vpn-entry", PathType: "vpn",
		Direction: "external_to_internal", EntryAssetID: rootID, TargetAssetID: ipID,
		Status: "available", Availability: "available",
	})
	if err != nil {
		t.Fatalf("upsert access path: %v", err)
	}
	privID, err := store.UpsertAssetPrivilege(AssetPrivilegeInput{
		TaskID: task.ID, AssetID: ipID, Account: "root",
		PrivilegeLevel: "root", AccessMethod: "ssh", Status: "active",
	})
	if err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}
	if privID <= 0 {
		t.Fatalf("privilege id = %d", privID)
	}
	footID, err := store.UpsertAssetFoothold(AssetFootholdInput{
		TaskID: task.ID, AssetID: ipID, Mechanism: "cron",
		Name: "persist", Location: "/etc/cron.d/agent", Status: "active",
	})
	if err != nil {
		t.Fatalf("upsert foothold: %v", err)
	}
	if footID <= 0 {
		t.Fatalf("foothold id = %d", footID)
	}
	if _, err := store.UpsertDNSRecord(DNSRecordInput{
		AssetID: ipID, RecordType: "PTR", Value: "example.test", ResolvedIPAssetID: ipID,
	}); err != nil {
		t.Fatalf("upsert dns: %v", err)
	}
	certID, err := store.UpsertTLSCertificate(TLSCertInput{
		SHA256: "abc123", Subject: "CN=example.test", Issuer: "CN=Test CA",
		SAN: []string{"example.test"},
	})
	if err != nil {
		t.Fatalf("upsert tls: %v", err)
	}
	if _, err := d.Exec(`INSERT INTO asset_tls_links(asset_id, cert_id, role) VALUES (?1, ?2, 'served')`, ipID, certID); err != nil {
		t.Fatalf("link tls: %v", err)
	}
	if _, err := store.RecordAssetIntelItem(AssetIntelItemInput{
		TaskID: task.ID, IntelType: "email", Title: "admin mailbox",
		Value: "admin@example.test", RelatedAssetID: ipID,
	}); err != nil {
		t.Fatalf("record intel: %v", err)
	}
	if _, err := store.RecordAssetAttackStep(AssetAttackStepInput{
		TaskID: task.ID, StepType: "lateral_move", Title: "reach 10.0.0.5",
		SourceAssetID: rootID, TargetAssetID: ipID, AccessPathID: pathID,
	}); err != nil {
		t.Fatalf("record attack step: %v", err)
	}
	if _, err := store.LinkAssetRelation(AssetRelationInput{
		SrcAssetID: ipID, DstAssetID: svcID, RelationType: "hosts",
	}); err != nil {
		t.Fatalf("link relation: %v", err)
	}

	got, err := store.GetAsset360(ipID)
	if err != nil {
		t.Fatalf("get asset 360: %v", err)
	}
	if got.Asset == nil || got.Asset.ID != ipID {
		t.Fatalf("asset = %+v, want id %d", got.Asset, ipID)
	}
	if got.Asset.DetailKind != "ip" {
		t.Fatalf("detail_kind = %q, want ip", got.Asset.DetailKind)
	}
	if got.Asset.OnlineStatus != "online" || got.Asset.ActivityLevel != "high" || got.Asset.ActivityScore != 87.5 {
		t.Fatalf("status projection = %q/%q/%.1f", got.Asset.OnlineStatus, got.Asset.ActivityLevel, got.Asset.ActivityScore)
	}
	if got.Asset.PrimaryCategoryID != catID {
		t.Fatalf("primary_category_id = %d, want %d", got.Asset.PrimaryCategoryID, catID)
	}
	if got.Details.IP == nil || got.Details.IP["ip"] != "10.0.0.5" {
		t.Fatalf("ip detail = %+v", got.Details.IP)
	}
	if got.Status == nil || got.Status.OnlineStatus != "online" || got.Status.ActivityScore != 87.5 {
		t.Fatalf("status = %+v", got.Status)
	}
	if len(got.Categories) != 1 || got.Categories[0].Code != "oa" {
		t.Fatalf("categories = %+v", got.Categories)
	}
	if len(got.DNS) != 1 || got.DNS[0].Value != "example.test" {
		t.Fatalf("dns = %+v", got.DNS)
	}
	if len(got.TLS) != 1 || got.TLS[0].SHA256 != "abc123" {
		t.Fatalf("tls = %+v", got.TLS)
	}
	if len(got.AccessPaths) != 1 || got.AccessPaths[0].Status != "available" {
		t.Fatalf("access paths = %+v", got.AccessPaths)
	}
	if len(got.Privileges) != 1 || got.Privileges[0].Account != "root" {
		t.Fatalf("privileges = %+v", got.Privileges)
	}
	if len(got.Footholds) != 1 || got.Footholds[0].Mechanism != "cron" {
		t.Fatalf("footholds = %+v", got.Footholds)
	}
	if len(got.Intel) != 1 || got.Intel[0].Value != "admin@example.test" {
		t.Fatalf("intel = %+v", got.Intel)
	}
	if len(got.AttackSteps) != 1 || got.AttackSteps[0].Title != "reach 10.0.0.5" {
		t.Fatalf("attack steps = %+v", got.AttackSteps)
	}
	if len(got.Relations) != 1 || got.Relations[0].RelationType != "hosts" {
		t.Fatalf("relations = %+v", got.Relations)
	}

	hits, err := store.QueryDSL("online_status==online AND has_privilege==true", "", 0, 50, 0)
	if err != nil {
		t.Fatalf("query status dsl: %v", err)
	}
	if !asset360HasID(hits, ipID) {
		t.Fatalf("online+privilege query did not return %d: %+v", ipID, hits)
	}

	rootHits, err := store.QueryDSL(`domain=example.test`, "", 0, 50, 0)
	if err != nil {
		t.Fatalf("query legacy domain: %v", err)
	}
	if !asset360HasID(rootHits, rootID) {
		t.Fatalf("domain= did not return root %d", rootID)
	}

	svcHits, err := store.QueryDSL(`service_name=ssh`, "", 0, 50, 0)
	if err != nil {
		t.Fatalf("query legacy service_name: %v", err)
	}
	if !asset360HasID(svcHits, svcID) {
		t.Fatalf("service_name= did not return service %d", svcID)
	}
}

func TestSetAssetStatusRejectsInvalidEnums(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()
	id, err := store.UpsertIP(UpsertIPReq{IP: "10.254.0.9"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if err := store.SetAssetStatus(AssetStatusInput{AssetID: id, OnlineStatus: "alive"}); err == nil {
		t.Fatalf("invalid online_status accepted")
	}
	if err := store.SetAssetStatus(AssetStatusInput{AssetID: id, ActivityLevel: "extreme"}); err == nil {
		t.Fatalf("invalid activity_level accepted")
	}
	if err := store.SetAssetStatus(AssetStatusInput{AssetID: id, OnlineStatus: "online", ActivityLevel: "high"}); err != nil {
		t.Fatalf("valid status rejected: %v", err)
	}
}

func TestRecordAssetProbeToleratesMalformedExtra(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()
	id, err := store.UpsertIP(UpsertIPReq{IP: "10.254.1.9"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if _, err := d.Exec(`UPDATE assets SET extra='not-json{' WHERE id=?1`, id); err != nil {
		t.Fatalf("poison extra: %v", err)
	}
	if err := store.RecordAssetProbe(id, AssetProbeInfo{
		Status: "alive", Target: "10.254.1.9:22", Method: "tcp",
		LatencyMS: 3, At: "2026-12-10T14:00:00Z",
	}); err != nil {
		t.Fatalf("probe with malformed extra: %v", err)
	}
	var extra string
	if err := d.QueryRow(`SELECT CAST(extra AS TEXT) FROM assets WHERE id=?1`, id).Scan(&extra); err != nil {
		t.Fatalf("load extra: %v", err)
	}
	var valid int
	if err := d.QueryRow(`SELECT json_valid(?1)`, extra).Scan(&valid); err != nil || valid != 1 {
		t.Fatalf("extra is not valid JSON: %q err=%v", extra, err)
	}
	if !strings.Contains(extra, `"probe"`) {
		t.Fatalf("extra.probe missing: %s", extra)
	}
}
