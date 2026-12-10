package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/db"
)

func newNetworkTestToolSet(t *testing.T) (*db.DB, *ToolSet, *db.Task) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "agent-network.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	task, err := d.CreateTask("network tools", "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	ts := NewToolSet(d.Exploration(task.ExplorationID), "work#1")
	ts.SetTaskID(task.ID)
	ts.SetAssetStore(d.Assets(), d.Companies())
	return d, ts, task
}

func callNetworkTool(t *testing.T, tool actool.CoreTool, payload any) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(payload)
	res, err := tool.Call(context.Background(), raw, nil)
	if err != nil {
		t.Fatalf("tool call: %v", err)
	}
	text := res.Flatten()
	var out map[string]any
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		t.Fatalf("unmarshal result: %v\nraw: %s", err, text)
	}
	return out
}

func jsonInt(t *testing.T, out map[string]any, key string) int64 {
	t.Helper()
	v, ok := out[key].(float64)
	if !ok {
		t.Fatalf("%s missing/not number in %+v", key, out)
	}
	return int64(v)
}

func TestRegisterSegmentTool(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	out := callNetworkTool(t, ts.registerNetworkSegment(), map[string]any{
		"cidr": "10.9.0.0/24", "label": "办公网", "layer": "internal",
		"confidence": "observed", "evidence": "nmap",
	})
	id := jsonInt(t, out, "id")
	if id <= 0 {
		t.Fatalf("id = %d", id)
	}
	var count int
	if err := d.QueryRow(`SELECT count(*) FROM network_segments WHERE id=?1 AND source_task_id=?2`, id, task.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("segment count = %d", count)
	}
}

func TestRegisterPivotTool(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	entryID, err := d.Assets().UpsertIP(db.UpsertIPReq{IP: "10.9.0.5", TaskID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	out := callNetworkTool(t, ts.registerPivot(), map[string]any{
		"entry_asset_id": entryID, "kind": "socks5",
		"proxy_url": "socks5://127.0.0.1:1080", "target_cidr": "10.9.1.0/24",
		"owner_phase": "exploit", "evidence": "frp job 7",
	})
	pivotID := jsonInt(t, out, "id")
	if pivotID <= 0 {
		t.Fatalf("pivot id = %d", pivotID)
	}
	var kind, status string
	if err := d.QueryRow(`SELECT kind, status FROM pivots WHERE id=?1 AND task_id=?2`, pivotID, task.ID).Scan(&kind, &status); err != nil {
		t.Fatal(err)
	}
	if kind != "socks5" || status != "active" {
		t.Fatalf("pivot = %s/%s", kind, status)
	}
	paths, err := d.Assets().Network().ListPaths(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) != 2 {
		t.Fatalf("paths = %+v", paths)
	}
	var hasEntryPivot, hasPivotSegment bool
	for _, p := range paths {
		if p.SrcKind == "asset" && p.SrcID == entryID && p.DstKind == "pivot" && p.DstID == pivotID && p.Rel == "via" {
			hasEntryPivot = true
		}
		if p.SrcKind == "pivot" && p.SrcID == pivotID && p.DstKind == "segment" && p.Rel == "reaches" {
			hasPivotSegment = true
		}
	}
	if !hasEntryPivot || !hasPivotSegment {
		t.Fatalf("paths = %+v", paths)
	}
}

func TestClosePivotTool(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	pivotID, err := d.Assets().Network().CreatePivot(db.PivotReq{TaskID: task.ID, Kind: "http"})
	if err != nil {
		t.Fatal(err)
	}
	callNetworkTool(t, ts.closePivot(), map[string]any{"pivot_id": pivotID, "reason": "done"})
	var status, evidence string
	if err := d.QueryRow(`SELECT status, evidence FROM pivots WHERE id=?1`, pivotID).Scan(&status, &evidence); err != nil {
		t.Fatal(err)
	}
	if status != "closed" || !strings.Contains(evidence, "done") {
		t.Fatalf("status/evidence = %s/%q", status, evidence)
	}
}

func TestUpsertHostAccessTool(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	assetID, err := d.Assets().UpsertIP(db.UpsertIPReq{IP: "10.9.0.6", TaskID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{
		"asset_id": assetID, "kind": "shell", "privilege": "user",
		"username": "www", "credential_ref": "cred-1", "status": "active", "evidence": "id",
	}
	first := jsonInt(t, callNetworkTool(t, ts.upsertHostAccess(), payload), "id")
	payload["privilege"] = "admin"
	second := jsonInt(t, callNetworkTool(t, ts.upsertHostAccess(), payload), "id")
	if first != second {
		t.Fatalf("ids = %d, %d", first, second)
	}
	rows, err := d.Assets().Network().ListHostAccess(task.ID, assetID, "active")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Privilege != "admin" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestListNetworkMapTool(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	other, err := d.CreateTask("other network task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	n := d.Assets().Network()
	if _, err := n.UpsertSegment(db.SegmentReq{CIDR: "10.9.2.0/24", Layer: "internal", SourceTaskID: task.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := n.UpsertSegment(db.SegmentReq{CIDR: "10.9.3.0/24", Layer: "internal", SourceTaskID: other.ID}); err != nil {
		t.Fatal(err)
	}
	out := callNetworkTool(t, ts.listNetworkMap(), map[string]any{})
	segments, _ := out["segments"].([]any)
	if len(segments) != 1 {
		t.Fatalf("segments = %+v", out["segments"])
	}
	seg, _ := segments[0].(map[string]any)
	if seg["cidr"] != "10.9.2.0/24" {
		t.Fatalf("segment = %+v", seg)
	}
	if _, ok := out["pivots"]; !ok {
		t.Fatalf("missing pivots: %+v", out)
	}
	if _, ok := out["accesses"]; !ok {
		t.Fatalf("missing accesses: %+v", out)
	}
	if _, ok := out["paths"]; !ok {
		t.Fatalf("missing paths: %+v", out)
	}
}

func TestInsertAssetsLinksSegmentAndPivot(t *testing.T) {
	d, ts, task := newNetworkTestToolSet(t)
	n := d.Assets().Network()
	segmentID, err := n.UpsertSegment(db.SegmentReq{CIDR: "10.9.4.0/24", Layer: "internal", SourceTaskID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := n.CreatePivot(db.PivotReq{TaskID: task.ID, Kind: "socks5", TargetCIDR: "10.9.4.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	out := callInsertAssets(t, ts, map[string]any{
		"assets": []any{map[string]any{
			"type": "ip", "ip": "10.9.4.9", "segment_id": segmentID, "via_pivot_id": pivotID,
		}},
	})
	if errs, _ := out["errors"].([]any); len(errs) > 0 {
		t.Fatalf("errors = %v", errs)
	}
	var gotSegment, gotPivot int64
	if err := d.QueryRow(`SELECT COALESCE(segment_id,0), COALESCE(via_pivot_id,0) FROM assets WHERE ip='10.9.4.9'`).Scan(&gotSegment, &gotPivot); err != nil {
		t.Fatal(err)
	}
	if gotSegment != segmentID || gotPivot != pivotID {
		t.Fatalf("links = %d/%d, want %d/%d", gotSegment, gotPivot, segmentID, pivotID)
	}
}

func TestInsertAssetsLinkFailureKeepsAsset(t *testing.T) {
	d, ts, _ := newNetworkTestToolSet(t)
	out := callInsertAssets(t, ts, map[string]any{
		"assets": []any{map[string]any{
			"type": "ip", "ip": "10.9.4.10", "via_pivot_id": 999999,
		}},
	})
	results, _ := out["results"].([]any)
	if len(results) != 1 {
		t.Fatalf("results = %+v", out)
	}
	errs, _ := out["errors"].([]any)
	if len(errs) == 0 {
		t.Fatalf("expected link error, got %+v", out)
	}
	var id int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE ip='10.9.4.10'`).Scan(&id); err != nil || id <= 0 {
		t.Fatalf("asset lost: %v %d", err, id)
	}
}

func TestNetworkToolsDualWriteOps(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	as := d.Assets()
	task, err := d.CreateTask("network-dual-write", "ops mirror", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "network-dual.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	ts := NewToolSet(nil, "")
	ts.SetAssetStore(as, d.Companies())
	ts.SetTaskID(task.ID)
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_, _ = as.DeleteByIDs([]int64{assetID})
	})

	pivotOut := callReadJSON(t, ts.registerPivot(), fmt.Sprintf(
		`{"entry_asset_id":%d,"kind":"socks5","proxy_url":"socks5://127.0.0.1:1080","target_cidr":"10.251.0.0/24","evidence":"fixture"}`, assetID))
	pivotID := jsonID(t, pivotOut)
	var legacyPivots int
	if err := d.QueryRow(`SELECT count(*) FROM pivots WHERE id=?1 AND task_id=?2`, pivotID, task.ID).Scan(&legacyPivots); err != nil {
		t.Fatalf("legacy pivot: %v", err)
	}
	if legacyPivots != 1 {
		t.Fatalf("legacy pivot rows = %d", legacyPivots)
	}
	var pathPivotID int64
	var pathType, pathStatus string
	if err := d.QueryRow(`
SELECT pivot_id, path_type, status FROM asset_access_paths
WHERE task_id=?1 AND pivot_id=?2`, task.ID, pivotID).Scan(&pathPivotID, &pathType, &pathStatus); err != nil {
		t.Fatalf("dual-written access path: %v", err)
	}
	if pathPivotID != pivotID || pathType != "proxy" || pathStatus != "available" {
		t.Fatalf("access path = pivot %d type %q status %q", pathPivotID, pathType, pathStatus)
	}

	accessOut := callReadJSON(t, ts.upsertHostAccess(), fmt.Sprintf(
		`{"asset_id":%d,"kind":"ssh","privilege":"admin","username":"netuser","status":"active","evidence":"whoami=root"}`, assetID))
	accessID := jsonID(t, accessOut)
	var legacyAccess int
	if err := d.QueryRow(`SELECT count(*) FROM host_access WHERE id=?1 AND task_id=?2`, accessID, task.ID).Scan(&legacyAccess); err != nil {
		t.Fatalf("legacy host access: %v", err)
	}
	if legacyAccess != 1 {
		t.Fatalf("legacy host_access rows = %d", legacyAccess)
	}
	var account, level, status string
	if err := d.QueryRow(`
SELECT account, privilege_level, status FROM asset_privileges
WHERE task_id=?1 AND asset_id=?2 AND access_method='ssh'`, task.ID, assetID).
		Scan(&account, &level, &status); err != nil {
		t.Fatalf("dual-written privilege: %v", err)
	}
	if account != "netuser" || level != "admin" || status != "active" {
		t.Fatalf("privilege = %q/%q/%q", account, level, status)
	}
}
