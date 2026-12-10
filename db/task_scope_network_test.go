package db

import (
	"strconv"
	"strings"
	"testing"
)

func TestCoverageZonePrefersSegmentLayer(t *testing.T) {
	n := CoverageGraphNode{Kind: "service", IP: "10.0.0.5", SegmentLayer: "boundary", SegmentLabel: "DMZ"}
	coverageZone(&n)
	if n.Zone != "boundary" {
		t.Fatalf("zone = %q, want boundary", n.Zone)
	}
	if !strings.Contains(n.ZoneReason, "DMZ") {
		t.Fatalf("zone reason = %q, want DMZ", n.ZoneReason)
	}
}

func TestCoverageZoneViaPivotFallsBackInternal(t *testing.T) {
	n := CoverageGraphNode{Kind: "ip", IP: "203.0.113.9", ViaPivotID: 7}
	coverageZone(&n)
	if n.Zone != "internal" {
		t.Fatalf("zone = %q, want internal", n.Zone)
	}
	if !strings.Contains(n.ZoneReason, "跳板") {
		t.Fatalf("zone reason = %q, want 跳板", n.ZoneReason)
	}
}

func hasEdge(edges []CoverageGraphEdge, src, dst string) bool {
	for _, e := range edges {
		if e.Src == src && e.Dst == dst {
			return true
		}
	}
	return false
}

func findNode(nodes []CoverageGraphNode, key string) *CoverageGraphNode {
	for i := range nodes {
		if nodes[i].Key == key {
			return &nodes[i]
		}
	}
	return nil
}

func TestCoverageGraphIncludesSegmentPivotAndPath(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "coverage network")
	assetID := mustIPAsset(t, d, task.ID, "10.0.0.5")
	if err := d.Assets().AddAutoScope(task.ID, "ip", "", "", "10.0.0.5"); err != nil {
		t.Fatal(err)
	}
	n := d.Assets().Network()
	segmentID, err := n.UpsertSegment(SegmentReq{
		CIDR: "10.0.0.0/24", Label: "生产区", Layer: "internal", SourceTaskID: task.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := n.CreatePivot(PivotReq{
		TaskID: task.ID, EntryAssetID: &assetID, Kind: "socks5",
		TargetCIDR: "10.0.0.0/24", TargetSegmentID: &segmentID, OwnerPhase: "exploit",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := n.UpsertHostAccess(HostAccessReq{
		TaskID: task.ID, AssetID: assetID, Kind: "shell", Privilege: "admin",
		PivotID: &pivotID, Status: "active",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := n.AddPath(PathReq{
		TaskID: task.ID, SrcKind: "pivot", SrcID: pivotID, DstKind: "segment", DstID: segmentID,
		Rel: "reaches", Confidence: "observed", CreatedByPhase: "lateral",
	}); err != nil {
		t.Fatal(err)
	}
	if err := n.SetAssetNetwork(assetID, &segmentID, &pivotID); err != nil {
		t.Fatal(err)
	}

	graph, err := d.Assets().BuildCoverageGraph(task.ID, 0)
	if err != nil {
		t.Fatalf("build graph: %v", err)
	}
	assetKey := assetKey(assetID)
	segmentKey := "s:" + strconv.FormatInt(segmentID, 10)
	pivotKey := "p:" + strconv.FormatInt(pivotID, 10)

	segment := findNode(graph.Nodes, segmentKey)
	if segment == nil || segment.Kind != "segment" || segment.Zone != "internal" || segment.Label != "生产区" {
		t.Fatalf("segment node = %+v", segment)
	}
	pivot := findNode(graph.Nodes, pivotKey)
	if pivot == nil || pivot.Kind != "pivot" || pivot.PivotKind != "socks5" || pivot.PivotStatus != "active" {
		t.Fatalf("pivot node = %+v", pivot)
	}
	asset := findNode(graph.Nodes, assetKey)
	if asset == nil || asset.AccessKind != "shell" || asset.AccessPrivilege != "admin" {
		t.Fatalf("asset node = %+v", asset)
	}
	if !hasEdge(graph.Edges, assetKey, segmentKey) {
		t.Fatalf("missing asset→segment edge: %+v", graph.Edges)
	}
	if !hasEdge(graph.Edges, pivotKey, segmentKey) {
		t.Fatalf("missing pivot→segment edge: %+v", graph.Edges)
	}
	hasRel := false
	for _, e := range graph.Edges {
		if e.Src == pivotKey && e.Dst == segmentKey && e.Rel != "" {
			hasRel = true
		}
	}
	if !hasRel {
		t.Fatalf("missing path rel on pivot→segment: %+v", graph.Edges)
	}
}

func TestCoverageGraphLegacyUnchanged(t *testing.T) {
	d := openNetworkTestDB(t)
	task := mustTask(t, d, "coverage legacy")
	assetID := mustIPAsset(t, d, task.ID, "10.0.0.5")
	if err := d.Assets().AddAutoScope(task.ID, "ip", "", "", "10.0.0.5"); err != nil {
		t.Fatal(err)
	}
	graph, err := d.Assets().BuildCoverageGraph(task.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	allowed := map[string]bool{
		"company": true, "root_domain": true, "subdomain": true, "ip": true,
		"service": true, "app": true, "endpoint": true,
	}
	for _, n := range graph.Nodes {
		if !allowed[n.Kind] {
			t.Fatalf("unexpected kind %q in legacy graph", n.Kind)
		}
		if n.Key == assetKey(assetID) && n.Zone != "internal" {
			t.Fatalf("legacy ip zone = %q, want internal", n.Zone)
		}
	}
}
