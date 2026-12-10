package db

import (
	"strings"
	"testing"
)

func mustTask(t *testing.T, d *DB, desc string) *Task {
	t.Helper()
	task, err := d.CreateTask(desc, "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	return task
}

func mustIPAsset(t *testing.T, d *DB, taskID int64, ip string) int64 {
	t.Helper()
	id, err := d.Assets().UpsertIP(UpsertIPReq{IP: ip, TaskID: taskID})
	if err != nil {
		t.Fatalf("upsert ip %s: %v", ip, err)
	}
	return id
}

func TestCreatePivotAndTaskIsolation(t *testing.T) {
	d := openNetworkTestDB(t)
	taskA := mustTask(t, d, "pivot A")
	taskB := mustTask(t, d, "pivot B")
	n := d.Assets().Network()
	pid, err := n.CreatePivot(PivotReq{
		TaskID: taskA.ID, Kind: "socks5", ProxyURL: "socks5://127.0.0.1:1080",
		TargetCIDR: "10.0.0.0/24", OwnerPhase: "exploit", Evidence: "frp job 1",
	})
	if err != nil {
		t.Fatalf("create pivot: %v", err)
	}
	gotB, err := n.ListPivots(taskB.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(gotB) != 0 {
		t.Fatalf("task B sees pivots: %+v", gotB)
	}
	gotA, err := n.ListPivots(taskA.ID, "active")
	if err != nil {
		t.Fatal(err)
	}
	if len(gotA) != 1 || gotA[0].ID != pid || gotA[0].Status != "active" {
		t.Fatalf("task A pivots = %+v", gotA)
	}
	if gotA[0].TargetCIDR != "10.0.0.0/24" {
		t.Fatalf("target cidr = %q", gotA[0].TargetCIDR)
	}
}

func TestClosePivot(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "pivot close")
	n := d.Assets().Network()
	pid, err := n.CreatePivot(PivotReq{TaskID: task.ID, Kind: "http", ProxyURL: "http://127.0.0.1:8081"})
	if err != nil {
		t.Fatal(err)
	}
	if err := n.ClosePivot(task.ID, pid, "engagement complete"); err != nil {
		t.Fatalf("close: %v", err)
	}
	all, err := n.ListPivots(task.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].Status != "closed" {
		t.Fatalf("after close = %+v", all)
	}
	if !strings.Contains(all[0].Evidence, "engagement complete") {
		t.Fatalf("evidence = %q", all[0].Evidence)
	}
	active, err := n.ListPivots(task.ID, "active")
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != 0 {
		t.Fatalf("active after close = %+v", active)
	}
}

func TestUpsertHostAccessIdempotentAndActive(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "host access")
	assetID := mustIPAsset(t, d, task.ID, "10.0.0.10")
	n := d.Assets().Network()
	first, err := n.UpsertHostAccess(HostAccessReq{
		TaskID: task.ID, AssetID: assetID, Kind: "shell", Privilege: "user",
		Username: "www", CredentialRef: "cred-1", Status: "active", Evidence: "id",
	})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := n.UpsertHostAccess(HostAccessReq{
		TaskID: task.ID, AssetID: assetID, Kind: "shell", Privilege: "admin",
		Username: "www", CredentialRef: "cred-1", Status: "active", Evidence: "sudo -l",
	})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if first != second {
		t.Fatalf("ids = %d, %d; want same", first, second)
	}
	got, err := n.ListHostAccess(task.ID, assetID, "active")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Privilege != "admin" {
		t.Fatalf("host access = %+v", got)
	}
	ok, err := n.ActiveAccessExists(task.ID, []int64{assetID})
	if err != nil || !ok {
		t.Fatalf("ActiveAccessExists(asset) = %v, %v", ok, err)
	}
	ok, err = n.ActiveAccessExists(task.ID, nil)
	if err != nil || !ok {
		t.Fatalf("ActiveAccessExists(any) = %v, %v", ok, err)
	}
	if err := n.SetHostAccessStatus(task.ID, first, "lost"); err != nil {
		t.Fatal(err)
	}
	ok, err = n.ActiveAccessExists(task.ID, []int64{assetID})
	if err != nil || ok {
		t.Fatalf("ActiveAccessExists after lost = %v, %v", ok, err)
	}
}

func TestAddPathIdempotent(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "path")
	n := d.Assets().Network()
	req := PathReq{
		TaskID: task.ID, SrcKind: "pivot", SrcID: 7, DstKind: "segment", DstID: 9,
		Rel: "reaches", Confidence: "observed", Evidence: "probe", CreatedByPhase: "lateral",
	}
	first, err := n.AddPath(req)
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := n.AddPath(req)
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if first != second {
		t.Fatalf("ids = %d, %d; want same", first, second)
	}
	paths, err := n.ListPaths(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) != 1 || paths[0].Rel != "reaches" {
		t.Fatalf("paths = %+v", paths)
	}
}

func TestSetAssetNetwork(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "asset network")
	assetID := mustIPAsset(t, d, task.ID, "10.0.0.11")
	n := d.Assets().Network()
	segmentID, err := n.UpsertSegment(SegmentReq{CIDR: "10.0.0.0/24", Layer: "internal", SourceTaskID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := n.CreatePivot(PivotReq{TaskID: task.ID, Kind: "socks5", TargetCIDR: "10.0.0.0/24"})
	if err != nil {
		t.Fatal(err)
	}
	if err := n.SetAssetNetwork(assetID, &segmentID, &pivotID); err != nil {
		t.Fatalf("set: %v", err)
	}
	assets, err := d.Assets().GetByIDs([]int64{assetID})
	if err != nil {
		t.Fatal(err)
	}
	if len(assets) != 1 || assets[0].SegmentID == nil || *assets[0].SegmentID != segmentID {
		t.Fatalf("segment link = %+v", assets)
	}
	if assets[0].ViaPivotID == nil || *assets[0].ViaPivotID != pivotID {
		t.Fatalf("pivot link = %+v", assets)
	}
}
