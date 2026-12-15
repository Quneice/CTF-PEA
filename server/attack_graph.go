package server

import (
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// Attack-path graph: the task's recorded network route (assets, segments,
// pivots, host access, network_paths) joined with findings. Unlike the
// exploration graph this is not a reasoning DAG — it answers "which path did the
// attack take from the entry point into the internal network".
type attackGraphNode struct {
	ID              string `json:"id"`
	Kind            string `json:"kind"` // external|asset|segment|pivot|finding
	Label           string `json:"label"`
	Sublabel        string `json:"sublabel,omitempty"`
	AssetID         int64  `json:"asset_id,omitempty"`
	SegmentID       int64  `json:"segment_id,omitempty"`
	PivotID         int64  `json:"pivot_id,omitempty"`
	FindingID       int64  `json:"finding_id,omitempty"`
	IP              string `json:"ip,omitempty"`
	URL             string `json:"url,omitempty"`
	Port            int    `json:"port,omitempty"`
	AppName         string `json:"app_name,omitempty"`
	ServiceType     string `json:"service_type,omitempty"`
	NetworkPosition string `json:"network_position,omitempty"`
	SegmentLabel    string `json:"segment_label,omitempty"`
	Severity        string `json:"severity,omitempty"`
	Confidence      string `json:"confidence,omitempty"`
	Status          string `json:"status,omitempty"`
	AccessKind      string `json:"access_kind,omitempty"`
	AccessPrivilege string `json:"access_privilege,omitempty"`
	FindingCount    int    `json:"finding_count,omitempty"`
}

type attackGraphEdge struct {
	Src        string `json:"src"`
	Dst        string `json:"dst"`
	Rel        string `json:"rel"`
	Confidence string `json:"confidence,omitempty"`
	Phase      string `json:"phase,omitempty"`
}

type attackGraphData struct {
	Nodes []attackGraphNode `json:"nodes"`
	Edges []attackGraphEdge `json:"edges"`
}

func attackNodeID(kind string, id int64) string {
	return kind + ":" + strconv.FormatInt(id, 10)
}

func attackAssetLabel(a *db.Asset) (label, sub string) {
	switch {
	case a.IP != "":
		label = a.IP
		if a.Port != nil && *a.Port > 0 {
			label += ":" + strconv.Itoa(*a.Port)
		}
	case a.URL != "":
		label = a.URL
	case a.Domain != "":
		label = a.Domain
	default:
		label = "#" + strconv.FormatInt(a.ID, 10)
	}
	parts := make([]string, 0, 3)
	if a.AppName != "" {
		parts = append(parts, a.AppName)
	} else if a.ServiceName != "" {
		parts = append(parts, a.ServiceName)
	} else if a.PageTitle != "" {
		parts = append(parts, a.PageTitle)
	}
	if a.NetworkPosition != "" && a.NetworkPosition != "unknown" {
		parts = append(parts, a.NetworkPosition)
	}
	if a.SegmentLabel != "" {
		parts = append(parts, a.SegmentLabel)
	}
	return label, strings.Join(parts, " · ")
}

func attackPivotLabel(p db.Pivot) (label, sub string) {
	label = p.Kind
	if p.TargetCIDR != "" {
		label += " → " + p.TargetCIDR
	}
	parts := make([]string, 0, 3)
	if p.ProxyURL != "" {
		parts = append(parts, p.ProxyURL)
	}
	if p.RemoteHost != "" {
		parts = append(parts, p.RemoteHost)
	}
	if p.Status != "" {
		parts = append(parts, p.Status)
	}
	return label, strings.Join(parts, " · ")
}

// buildAttackGraph is pure so the graph shape is unit-testable without a DB.
func buildAttackGraph(
	assets []*db.Asset,
	segments []db.NetworkSegment,
	pivots []db.Pivot,
	accesses []db.HostAccess,
	paths []db.NetworkPath,
	findings []*db.DBFinding,
) attackGraphData {
	nodes := map[string]*attackGraphNode{}
	edges := map[string]attackGraphEdge{}
	addNode := func(n *attackGraphNode) *attackGraphNode {
		if n == nil || n.ID == "" {
			return n
		}
		if old, ok := nodes[n.ID]; ok {
			return old
		}
		nodes[n.ID] = n
		return n
	}
	addEdge := func(src, dst, rel, confidence, phase string) {
		if src == "" || dst == "" || src == dst {
			return
		}
		key := src + "|" + rel + "|" + dst
		if _, ok := edges[key]; ok {
			return
		}
		edges[key] = attackGraphEdge{Src: src, Dst: dst, Rel: rel, Confidence: confidence, Phase: phase}
	}

	assetByID := make(map[int64]*db.Asset, len(assets))
	for _, a := range assets {
		if a == nil {
			continue
		}
		assetByID[a.ID] = a
		label, sub := attackAssetLabel(a)
		node := &attackGraphNode{
			ID: attackNodeID("asset", a.ID), Kind: "asset", Label: label, Sublabel: sub,
			AssetID: a.ID, IP: a.IP, URL: a.URL, AppName: a.AppName,
			ServiceType: a.ServiceType, NetworkPosition: a.NetworkPosition, SegmentLabel: a.SegmentLabel,
		}
		if a.SegmentID != nil {
			node.SegmentID = *a.SegmentID
		}
		if a.Port != nil {
			node.Port = *a.Port
		}
		addNode(node)
	}
	segmentByID := make(map[int64]db.NetworkSegment, len(segments))
	for _, s := range segments {
		segmentByID[s.ID] = s
		addNode(&attackGraphNode{
			ID: attackNodeID("segment", s.ID), Kind: "segment",
			Label: s.CIDR, Sublabel: s.Label, SegmentID: s.ID,
		})
	}
	pivotByID := make(map[int64]db.Pivot, len(pivots))
	for _, p := range pivots {
		pivotByID[p.ID] = p
		label, sub := attackPivotLabel(p)
		addNode(&attackGraphNode{
			ID: attackNodeID("pivot", p.ID), Kind: "pivot", Label: label, Sublabel: sub,
			PivotID: p.ID, Status: p.Status,
		})
	}
	// Host access annotates the asset card (shell/ssh/web + privilege), it is not
	// a separate hop in the network path.
	for _, h := range accesses {
		id := attackNodeID("asset", h.AssetID)
		node := nodes[id]
		if node == nil {
			node = addNode(&attackGraphNode{ID: id, Kind: "asset", Label: "#" + strconv.FormatInt(h.AssetID, 10), AssetID: h.AssetID})
		}
		if h.Kind != "" {
			node.AccessKind = h.Kind
		}
		if h.Privilege != "" {
			node.AccessPrivilege = h.Privilege
		}
	}
	// Findings are exploit steps: asset --has_finding--> finding.
	findingAssets := map[int64]bool{}
	for _, f := range findings {
		if f == nil {
			continue
		}
		fid := attackNodeID("finding", f.ID)
		label := f.Name
		if label == "" {
			label = f.VulnClass
		}
		if label == "" {
			label = "finding #" + strconv.FormatInt(f.ID, 10)
		}
		sub := strings.Join([]string{f.Severity, f.Confidence}, " · ")
		addNode(&attackGraphNode{
			ID: fid, Kind: "finding", Label: label, Sublabel: sub,
			FindingID: f.ID, Severity: f.Severity, Confidence: f.Confidence, Status: f.Status,
		})
		for _, aid := range f.AssetIDs {
			if aid <= 0 {
				continue
			}
			findingAssets[aid] = true
			assetNodeID := attackNodeID("asset", aid)
			node := nodes[assetNodeID]
			if node == nil {
				node = addNode(&attackGraphNode{ID: assetNodeID, Kind: "asset", Label: "#" + strconv.FormatInt(aid, 10), AssetID: aid})
			}
			node.FindingCount++
			addEdge(assetNodeID, fid, "has_finding", "", "")
		}
	}
	// A segment structurally contains every asset whose SegmentID points at it.
	// This closes the chain pivot -> segment -> host -> next pivot.
	for _, a := range assets {
		if a == nil || a.SegmentID == nil || *a.SegmentID <= 0 {
			continue
		}
		if _, ok := segmentByID[*a.SegmentID]; !ok {
			continue
		}
		addEdge(attackNodeID("segment", *a.SegmentID), attackNodeID("asset", a.ID), "contains", "", "")
	}
	// Recorded reachability edges.
	incomingAsset := map[int64]bool{}
	reachedSegments := map[int64]bool{}
	for _, p := range paths {
		src := attackNodeID(p.SrcKind, p.SrcID)
		dst := attackNodeID(p.DstKind, p.DstID)
		if nodes[src] == nil {
			addNode(&attackGraphNode{ID: src, Kind: p.SrcKind, Label: p.SrcKind + " #" + strconv.FormatInt(p.SrcID, 10)})
		}
		if nodes[dst] == nil {
			addNode(&attackGraphNode{ID: dst, Kind: p.DstKind, Label: p.DstKind + " #" + strconv.FormatInt(p.DstID, 10)})
		}
		if p.DstKind == "asset" {
			incomingAsset[p.DstID] = true
		}
		if p.DstKind == "segment" {
			reachedSegments[p.DstID] = true
		}
		addEdge(src, dst, p.Rel, p.Confidence, p.CreatedByPhase)
	}
	// Pivot fallback edges when the agent registered a pivot but did not write the
	// corresponding network_path rows.
	for _, p := range pivots {
		pivotID := attackNodeID("pivot", p.ID)
		if p.EntryAssetID != nil && *p.EntryAssetID > 0 {
			addEdge(attackNodeID("asset", *p.EntryAssetID), pivotID, "via", "", p.OwnerPhase)
		}
		if p.TargetSegmentID != nil && *p.TargetSegmentID > 0 {
			reachedSegments[*p.TargetSegmentID] = true
			addEdge(pivotID, attackNodeID("segment", *p.TargetSegmentID), "reaches", "", p.OwnerPhase)
		}
	}
	// External entry: assets with a finding and no incoming recorded path that
	// are either explicitly external/boundary (or unclassified), or sit in a
	// segment no pivot/path reaches yet. Lab data marks everything "internal",
	// including the exposed Grafana/SSH services in the first-hop host segment;
	// the unreached-segment rule keeps those entry points visible.
	for aid := range findingAssets {
		if incomingAsset[aid] {
			continue
		}
		a := assetByID[aid]
		position := ""
		hasSegment, segmentReached := false, false
		if a != nil {
			position = strings.ToLower(a.NetworkPosition)
			if a.SegmentID != nil && *a.SegmentID > 0 {
				hasSegment = true
				segmentReached = reachedSegments[*a.SegmentID]
			}
		}
		switch position {
		case "", "unknown", "external", "boundary":
		case "internal":
			if !hasSegment || segmentReached {
				continue
			}
		default:
			continue
		}
		addNode(&attackGraphNode{ID: "external", Kind: "external", Label: "外部攻击者", Sublabel: "DMZ 入口"})
		addEdge("external", attackNodeID("asset", aid), "entry", "", "")
	}

	out := attackGraphData{Nodes: make([]attackGraphNode, 0, len(nodes)), Edges: make([]attackGraphEdge, 0, len(edges))}
	for _, n := range nodes {
		out.Nodes = append(out.Nodes, *n)
	}
	for _, e := range edges {
		out.Edges = append(out.Edges, e)
	}
	sort.Slice(out.Nodes, func(i, j int) bool { return out.Nodes[i].ID < out.Nodes[j].ID })
	sort.Slice(out.Edges, func(i, j int) bool {
		if out.Edges[i].Src != out.Edges[j].Src {
			return out.Edges[i].Src < out.Edges[j].Src
		}
		if out.Edges[i].Rel != out.Edges[j].Rel {
			return out.Edges[i].Rel < out.Edges[j].Rel
		}
		return out.Edges[i].Dst < out.Edges[j].Dst
	})
	return out
}

// taskAttackGraph serves the task's attack path graph.
func (s *Server) taskAttackGraph(w http.ResponseWriter, r *http.Request) {
	taskID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || taskID <= 0 {
		writeErr(w, http.StatusBadRequest, "invalid task id")
		return
	}
	task, err := s.m.pg.GetTask(taskID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if task == nil {
		writeErr(w, http.StatusNotFound, "task not found")
		return
	}
	as := s.m.Assets()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "asset store 未启用")
		return
	}
	ns := as.Network()
	segments, err := ns.ListSegments(nil, taskID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	pivots, err := ns.ListPivots(taskID, "")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	accesses, err := ns.ListHostAccess(taskID, 0, "")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	paths, err := ns.ListPaths(taskID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	findings, _, err := s.m.pg.ListFindingsPage(db.FindingFilter{TaskID: strconv.FormatInt(taskID, 10)}, 1, 500)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	assetIDs := map[int64]bool{}
	add := func(id int64) {
		if id > 0 {
			assetIDs[id] = true
		}
	}
	for _, p := range pivots {
		if p.EntryAssetID != nil {
			add(*p.EntryAssetID)
		}
	}
	for _, h := range accesses {
		add(h.AssetID)
	}
	for _, p := range paths {
		if p.SrcKind == "asset" {
			add(p.SrcID)
		}
		if p.DstKind == "asset" {
			add(p.DstID)
		}
	}
	for _, f := range findings {
		for _, id := range f.AssetIDs {
			add(id)
		}
	}
	ids := make([]int64, 0, len(assetIDs))
	for id := range assetIDs {
		ids = append(ids, id)
	}
	assets, err := as.GetByIDs(ids)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	// Assets inherited from another task may reference a segment that did not
	// originate from this task (source_task_id differs), so ListSegments(taskID)
	// alone can omit it. Pull in any missing referenced segments.
	haveSeg := map[int64]bool{}
	for _, seg := range segments {
		haveSeg[seg.ID] = true
	}
	needSeg := map[int64]bool{}
	addSeg := func(id int64) {
		if id > 0 && !haveSeg[id] {
			needSeg[id] = true
		}
	}
	for _, a := range assets {
		if a != nil && a.SegmentID != nil {
			addSeg(*a.SegmentID)
		}
	}
	for _, p := range pivots {
		if p.TargetSegmentID != nil {
			addSeg(*p.TargetSegmentID)
		}
	}
	for _, p := range paths {
		if p.SrcKind == "segment" {
			addSeg(p.SrcID)
		}
		if p.DstKind == "segment" {
			addSeg(p.DstID)
		}
	}
	if len(needSeg) > 0 {
		all, err := ns.ListSegments(nil, 0)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		for _, seg := range all {
			if needSeg[seg.ID] {
				segments = append(segments, seg)
			}
		}
	}
	writeJSON(w, http.StatusOK, buildAttackGraph(assets, segments, pivots, accesses, paths, findings))
}
