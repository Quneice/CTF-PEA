package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestTaskAttackGraphHTTP(t *testing.T) {
	s := newConversationArtifactServer(t)
	task, err := s.m.pg.CreateTask("attack graph task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.m.pg.DeleteTask(task.ID) }()

	var assetID int64
	if err := s.m.pg.QueryRow(`INSERT INTO assets(type,ip,port,app_name,network_position)
VALUES ('service','192.168.33.128',13000,'Grafana','external') RETURNING id`).Scan(&assetID); err != nil {
		t.Fatal(err)
	}
	ns := s.m.Assets().Network()
	segID, err := ns.UpsertSegment(db.SegmentReq{CIDR: "172.28.20.0/24", Label: "office", SourceTaskID: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := ns.CreatePivot(db.PivotReq{
		TaskID: task.ID, EntryAssetID: &assetID, Kind: "socks5", TargetSegmentID: &segID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ns.AddPath(db.PathReq{
		TaskID: task.ID, SrcKind: "asset", SrcID: assetID, DstKind: "pivot", DstID: pivotID, Rel: "via",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.m.pg.Exec(`INSERT INTO findings(task_id,vulnclass,name,severity,summary,asset_ids)
VALUES (?1,'path_traversal','Grafana CVE','critical','fixture',?2)`, task.ID, fmt.Sprintf("[%d]", assetID)); err != nil {
		t.Fatal(err)
	}
	// A segment discovered by another task (no source_task_id) but referenced by
	// this task's asset must still be pulled into the graph.
	crossSeg, err := ns.UpsertSegment(db.SegmentReq{CIDR: "192.168.33.0/24", Label: "靶场内网"})
	if err != nil {
		t.Fatal(err)
	}
	var hostAssetID int64
	if err := s.m.pg.QueryRow(`INSERT INTO assets(type,ip,port,service_name,network_position,segment_id)
VALUES ('service','192.168.33.128',18022,'ssh','internal',?1) RETURNING id`, crossSeg).Scan(&hostAssetID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.m.pg.Exec(`INSERT INTO findings(task_id,vulnclass,name,severity,summary,asset_ids)
VALUES (?1,'weak_credentials','jump ssh','high','fixture',?2)`, task.ID, fmt.Sprintf("[%d]", hostAssetID)); err != nil {
		t.Fatal(err)
	}

	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/tasks/"+strconv.FormatInt(task.ID, 10)+"/attack-graph", nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("attack-graph = %d %s", rec.Code, rec.Body.String())
	}
	var g attackGraphData
	if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil {
		t.Fatal(err)
	}
	hasEdge := func(src, rel, dst string) bool {
		for _, e := range g.Edges {
			if e.Src == src && e.Rel == rel && e.Dst == dst {
				return true
			}
		}
		return false
	}
	assetNode := attackNodeID("asset", assetID)
	pivotNode := attackNodeID("pivot", pivotID)
	segNode := attackNodeID("segment", segID)
	if !hasEdge("external", "entry", assetNode) ||
		!hasEdge(assetNode, "via", pivotNode) ||
		!hasEdge(pivotNode, "reaches", segNode) {
		t.Fatalf("attack path missing: %+v", g.Edges)
	}
	foundFinding := false
	for _, e := range g.Edges {
		if e.Src == assetNode && e.Rel == "has_finding" && strings.HasPrefix(e.Dst, "finding:") {
			foundFinding = true
		}
	}
	if !foundFinding {
		t.Fatalf("finding edge missing: %+v", g.Edges)
	}
	crossSegNode := attackNodeID("segment", crossSeg)
	hostNode := attackNodeID("asset", hostAssetID)
	if !hasEdge(crossSegNode, "contains", hostNode) {
		t.Fatalf("cross-task segment contains edge missing: %+v", g.Edges)
	}
	if !hasEdge("external", "entry", hostNode) {
		t.Fatalf("exposed asset in unreached segment should be an entry: %+v", g.Edges)
	}
}

func TestBuildAttackGraphJoinsNetworkAndFindings(t *testing.T) {
	p13000, p8080, p6379 := 13000, 8080, 6379
	entry, jump, jenkins, redis, jumpSSH := int64(10), int64(11), int64(12), int64(13), int64(14)
	office, core, labHost := int64(7), int64(8), int64(9)
	pivot1, pivot2 := int64(1), int64(2)
	segOf := func(id int64) *int64 { return &id }
	assets := []*db.Asset{
		{ID: entry, IP: "192.168.33.128", Port: &p13000, AppName: "Grafana", NetworkPosition: "internal", SegmentID: segOf(labHost)},
		{ID: jump, IP: "192.168.33.128", AppName: "dmz-jump", NetworkPosition: "internal", SegmentID: segOf(labHost)},
		{ID: jumpSSH, IP: "192.168.33.128", Port: intPtr(18022), AppName: "dmz-jump ssh", NetworkPosition: "internal", SegmentID: segOf(labHost)},
		{ID: jenkins, IP: "172.28.20.20", Port: &p8080, AppName: "Jenkins", NetworkPosition: "internal", SegmentID: segOf(office)},
		{ID: redis, IP: "172.28.30.30", Port: &p6379, AppName: "Redis", NetworkPosition: "internal", SegmentID: segOf(core)},
	}
	segments := []db.NetworkSegment{
		{ID: office, CIDR: "172.28.20.0/24", Label: "办公网"},
		{ID: core, CIDR: "172.28.30.0/24", Label: "核心区"},
		{ID: labHost, CIDR: "192.168.33.0/24", Label: "靶场内网"},
	}
	pivots := []db.Pivot{
		{ID: pivot1, EntryAssetID: &jump, TargetSegmentID: &office, Kind: "socks5", Status: "active"},
		{ID: pivot2, EntryAssetID: &jenkins, TargetSegmentID: &core, Kind: "socks5", Status: "active"},
	}
	accesses := []db.HostAccess{
		{AssetID: jump, Kind: "ssh", Privilege: "user"},
		{AssetID: jenkins, Kind: "web", Privilege: "admin"},
	}
	paths := []db.NetworkPath{
		{SrcKind: "asset", SrcID: jump, DstKind: "pivot", DstID: pivot1, Rel: "via", Confidence: "observed"},
		{SrcKind: "pivot", SrcID: pivot1, DstKind: "segment", DstID: office, Rel: "reaches", Confidence: "observed"},
		{SrcKind: "asset", SrcID: jenkins, DstKind: "pivot", DstID: pivot2, Rel: "via", Confidence: "observed"},
		{SrcKind: "pivot", SrcID: pivot2, DstKind: "segment", DstID: core, Rel: "reaches", Confidence: "observed"},
	}
	findings := []*db.DBFinding{
		{ID: 101, Name: "Grafana CVE", Severity: "critical", AssetIDs: []int64{entry}},
		{ID: 102, Name: "Jenkins RCE", Severity: "critical", AssetIDs: []int64{jenkins}},
		{ID: 103, Name: "Redis unauth", Severity: "high", AssetIDs: []int64{redis}},
		{ID: 104, Name: "jump SSH weak creds", Severity: "high", AssetIDs: []int64{jumpSSH}},
	}

	g := buildAttackGraph(assets, segments, pivots, accesses, paths, findings)
	node := func(id string) *attackGraphNode {
		for i := range g.Nodes {
			if g.Nodes[i].ID == id {
				return &g.Nodes[i]
			}
		}
		return nil
	}
	edge := func(src, rel, dst string) bool {
		for _, e := range g.Edges {
			if e.Src == src && e.Rel == rel && e.Dst == dst {
				return true
			}
		}
		return false
	}

	if node("external") == nil {
		t.Fatal("missing external entry node")
	}
	if !edge("external", "entry", "asset:10") {
		t.Fatal("missing external -> Grafana entry edge")
	}
	if node("asset:10") == nil || node("asset:11") == nil || node("asset:12") == nil || node("asset:13") == nil {
		t.Fatalf("missing asset nodes: %+v", g.Nodes)
	}
	if !edge("asset:10", "has_finding", "finding:101") {
		t.Fatal("missing finding edge")
	}
	if !edge("asset:11", "via", "pivot:1") || !edge("pivot:1", "reaches", "segment:7") {
		t.Fatalf("missing office pivot path: %+v", g.Edges)
	}
	if !edge("asset:12", "via", "pivot:2") || !edge("pivot:2", "reaches", "segment:8") {
		t.Fatalf("missing core pivot path: %+v", g.Edges)
	}
	if edge("external", "entry", "asset:13") {
		t.Fatal("internal Redis must not be marked as an external entry")
	}
	if edge("external", "entry", "asset:12") {
		t.Fatal("Jenkins in a pivot-reached segment must not be marked as an external entry")
	}
	// Real lab data records every asset as internal; an exposed service belongs
	// to a segment no pivot reaches, so it is still the entry point.
	if !edge("external", "entry", "asset:14") {
		t.Fatalf("exposed service in unreached segment should be an entry: %+v", g.Edges)
	}
	if !edge("segment:9", "contains", "asset:10") || !edge("segment:9", "contains", "asset:14") {
		t.Fatalf("segment contains edges missing: %+v", g.Edges)
	}
	if !edge("segment:7", "contains", "asset:12") || !edge("segment:8", "contains", "asset:13") {
		t.Fatalf("segment contains edges missing: %+v", g.Edges)
	}
	if node("asset:10").SegmentID != 9 || node("asset:10").FindingCount != 1 {
		t.Fatalf("asset segment/finding count not populated: %+v", node("asset:10"))
	}
	if node("asset:11").AccessKind != "ssh" || node("asset:12").AccessPrivilege != "admin" {
		t.Fatalf("host access not annotated: %+v", node("asset:11"))
	}
	// No duplicate edges after path + pivot fallback merge.
	seen := map[string]int{}
	for _, e := range g.Edges {
		seen[e.Src+"|"+e.Rel+"|"+e.Dst]++
		if seen[e.Src+"|"+e.Rel+"|"+e.Dst] > 1 {
			t.Fatalf("duplicate edge: %+v", e)
		}
	}
}
