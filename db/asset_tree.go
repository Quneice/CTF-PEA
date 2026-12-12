package db

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Asset library tree: the same parent rules as the findings asset tree
// (company → root_domain/ip/app → subdomain → service → endpoint) but over the
// whole library, with network-model metadata attached to each node. Filters use
// the existing DSL; a type-only filter is structural, so expanding an IP still
// shows all of its services/endpoints even though their type differs.

type AssetTreeNode struct {
	Key    string `json:"key"`
	Parent string `json:"parent,omitempty"`
	Kind   string `json:"kind"`
	Label  string `json:"label"`

	AssetID   int64  `json:"asset_id,omitempty"`
	CompanyID int64  `json:"company_id,omitempty"`
	Status    string `json:"asset_status,omitempty"`
	LastSeen  string `json:"last_seen,omitempty"`

	SegmentID    *int64 `json:"segment_id,omitempty"`
	SegmentLabel string `json:"segment_label,omitempty"`
	SegmentLayer string `json:"segment_layer,omitempty"`
	ViaPivotID   *int64 `json:"via_pivot_id,omitempty"`
	PivotKind    string `json:"pivot_kind,omitempty"`
	PivotStatus  string `json:"pivot_status,omitempty"`

	DetailKind        string  `json:"detail_kind,omitempty"`
	OnlineStatus      string  `json:"online_status,omitempty"`
	ActivityLevel     string  `json:"activity_level,omitempty"`
	ActivityScore     float64 `json:"activity_score,omitempty"`
	NetworkPosition   string  `json:"network_position,omitempty"`
	PrimaryCategoryID int64   `json:"primary_category_id,omitempty"`
	CategoryName      string  `json:"category_name,omitempty"`
	PrivilegeCount    int     `json:"privilege_count,omitempty"`
	FootholdCount     int     `json:"foothold_count,omitempty"`
	AccessPathCount   int     `json:"access_path_count,omitempty"`
	// PrivilegeSummary is the strongest active privilege, e.g.
	// "root@root · ssh(定时任务 RCE)", so the asset table can show that an
	// asset is owned and by what method without opening the 360 drawer.
	PrivilegeSummary string `json:"privilege_summary,omitempty"`
	// Summary is a compact, type-specific secondary row (ICP/record/ports/tech…).
	Summary string `json:"summary,omitempty"`
	// Matched marks assets that satisfy the active filter. Ancestors shown for
	// context and structural descendants (type-only subtree expansion) are false,
	// so "select all filtered results" never picks context-only rows.
	Matched bool `json:"matched,omitempty"`

	// Subtree counts (descendants only) for expandable rows.
	Services  int `json:"services,omitempty"`
	Endpoints int `json:"endpoints,omitempty"`

	// 漏洞聚合(该节点及其子树上仍有效的 finding,按 finding 去重)。
	// 用于资产库直接标出「哪些目标有漏洞」;已修复/误报/忽略/重复不计。
	Findings int `json:"findings,omitempty"`
	Critical int `json:"critical,omitempty"`
	High     int `json:"high,omitempty"`
	Medium   int `json:"medium,omitempty"`
	Low      int `json:"low,omitempty"`
}

type AssetTree struct {
	Nodes   []AssetTreeNode `json:"nodes"`
	Matched int             `json:"matched"`
	Total   int             `json:"total"`
}

type assetTreeMeta struct {
	status            string
	lastSeen          string
	segmentID         int64
	segmentName       string
	segmentZone       string
	pivotID           int64
	pivotKind         string
	pivotStatus       string
	detailKind        string
	onlineStatus      string
	activityLevel     string
	activityScore     float64
	networkPosition   string
	primaryCategoryID int64
	categoryName      string
	privilegeCount    int
	footholdCount     int
	accessPathCount   int
	privilegeSummary  string
	icp               string
	cSegment          string
	recordType        string
	recordValue       string
	statusCode        int
	pageTitle         string
	technologies      string
	bundleID          string
	appICP            string
	openPorts         string
	boundDomains      string
	params            string
}

// BuildAssetTree loads the library once, then prunes to the filtered subtrees.
// dsl/type empty means the whole library.
func (d *DB) BuildAssetTree(dsl, typ string) (*AssetTree, error) {
	rows, err := d.Query(`SELECT a.id, a.type, COALESCE(a.company_id,0),
       COALESCE(a.domain,''), COALESCE(a.root_domain,''), COALESCE(a.ip,''),
       COALESCE(a.url,''), COALESCE(a.port,0), COALESCE(a.service_type,''),
       COALESCE(a.app_name,''), COALESCE(a.asset_status,''), CAST(a.last_seen AS TEXT),
       COALESCE(a.segment_id,0), COALESCE(seg.label,''), COALESCE(seg.layer,''),
       COALESCE(a.via_pivot_id,0), COALESCE(p.kind,''), COALESCE(p.status,''),
       COALESCE(a.detail_kind,''), COALESCE(a.online_status,'unknown'),
       COALESCE(a.activity_level,'unknown'), COALESCE(a.activity_score,0),
       COALESCE(a.network_position,'unknown'), COALESCE(a.primary_category_id,0),
       COALESCE(cat.name,''), COALESCE(a.privilege_count,0), COALESCE(a.foothold_count,0),
       COALESCE(a.access_path_count,0),
       COALESCE((SELECT p.account || '@' || p.privilege_level ||
           CASE WHEN COALESCE(p.access_method,'') <> '' THEN ' · ' || p.access_method ELSE '' END
         FROM asset_privileges p
         WHERE p.asset_id = a.id AND p.status='active'
         ORDER BY CASE p.privilege_level
             WHEN 'domain_admin' THEN 6 WHEN 'root' THEN 5 WHEN 'system' THEN 4
             WHEN 'admin' THEN 3 WHEN 'user' THEN 2 ELSE 1 END DESC, p.id DESC
         LIMIT 1), ''),
       COALESCE(a.icp,''), COALESCE(a.c_segment,''), COALESCE(a.record_type,''),
       COALESCE(a.record_value,'[]'), COALESCE(a.status_code,0), COALESCE(a.page_title,''),
       COALESCE(a.technologies,'[]'), COALESCE(a.bundle_id,''), COALESCE(a.app_icp,''),
       COALESCE(a.open_ports,'[]'), COALESCE(a.bound_domains,'[]'), COALESCE(a.params,'[]')
FROM assets a
LEFT JOIN network_segments seg ON seg.id = a.segment_id
LEFT JOIN pivots p ON p.id = a.via_pivot_id
LEFT JOIN asset_categories cat ON cat.id = a.primary_category_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byID := map[int64]*assetRow{}
	metaByID := map[int64]assetTreeMeta{}
	for rows.Next() {
		a := &assetRow{}
		var meta assetTreeMeta
		if err := rows.Scan(&a.id, &a.kind, &a.companyID, &a.domain, &a.rootDomain, &a.ip,
			&a.url, &a.port, &a.serviceType, &a.appName,
			&meta.status, &meta.lastSeen, &meta.segmentID, &meta.segmentName, &meta.segmentZone,
			&meta.pivotID, &meta.pivotKind, &meta.pivotStatus,
			&meta.detailKind, &meta.onlineStatus, &meta.activityLevel, &meta.activityScore,
			&meta.networkPosition, &meta.primaryCategoryID, &meta.categoryName,
			&meta.privilegeCount, &meta.footholdCount, &meta.accessPathCount, &meta.privilegeSummary,
			&meta.icp, &meta.cSegment, &meta.recordType, &meta.recordValue,
			&meta.statusCode, &meta.pageTitle, &meta.technologies, &meta.bundleID,
			&meta.appICP, &meta.openPorts, &meta.boundDomains, &meta.params); err != nil {
			return nil, err
		}
		byID[a.id] = a
		metaByID[a.id] = meta
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	nodes, parentOf := assembleAssetLibraryNodes(byID)
	pivotNodes, err := d.attachPivotNodes(nodes, parentOf, byID, metaByID)
	if err != nil {
		return nil, err
	}
	if err := d.attachCompanyNodes(nodes, parentOf); err != nil {
		return nil, err
	}
	findingStats, err := d.loadAssetFindingStats(nodes, parentOf)
	if err != nil {
		return nil, err
	}
	children := map[string][]string{}
	for key, parent := range parentOf {
		children[parent] = append(children[parent], key)
	}

	visible := map[string]bool{}
	matched := 0
	// matchedIDs stays nil for an unfiltered tree: every node is a match.
	var matchedIDs map[int64]bool
	if dsl == "" && typ == "" {
		for key := range nodes {
			visible[key] = true
		}
		matched = len(byID)
	} else {
		ids, err := d.assetIDsMatching(dsl, typ)
		if err != nil {
			return nil, err
		}
		matchedIDs = ids
		matched = len(ids)
		for id := range ids {
			key := assetKey(id)
			if _, ok := nodes[key]; !ok {
				continue
			}
			// ancestors (company/root/synthetic roots)
			for k := key; k != ""; k = parentOf[k] {
				visible[k] = true
			}
			// A pure type filter is a subtree selector: expanding an IP must
			// reveal services/endpoints even though their type differs.
			if dsl == "" && typ != "" {
				queue := []string{key}
				for len(queue) > 0 {
					cur := queue[0]
					queue = queue[1:]
					for _, child := range children[cur] {
						if !visible[child] {
							visible[child] = true
							queue = append(queue, child)
						}
					}
				}
			}
		}
	}
	// Keep synthetic/company parents whose child survived.
	for key := range nodes {
		if visible[key] {
			for p := parentOf[key]; p != ""; p = parentOf[p] {
				visible[p] = true
			}
		}
	}

	descServices := map[string]int{}
	descEndpoints := map[string]int{}
	var walk func(string) (int, int)
	walk = func(key string) (int, int) {
		if svc, ok := descServices[key]; ok {
			return svc, descEndpoints[key]
		}
		svc, ep := 0, 0
		for _, child := range children[key] {
			if !visible[child] {
				continue
			}
			csvc, cep := walk(child)
			if n := nodes[child]; n != nil {
				if n.Kind == "service" {
					csvc++
				}
				if n.Kind == "endpoint" {
					cep++
				}
			}
			svc += csvc
			ep += cep
		}
		descServices[key], descEndpoints[key] = svc, ep
		return svc, ep
	}

	out := make([]AssetTreeNode, 0, len(visible))
	for key := range visible {
		n := nodes[key]
		if n == nil {
			continue
		}
		svc, ep := walk(key)
		if pn, ok := pivotNodes[key]; ok {
			// 合成的「内网」下拉节点:没有 asset_id,只作为入口资产的分组。
			pn.Services, pn.Endpoints = svc, ep
			applyAssetFindingStats(&pn, findingStats[key])
			out = append(out, pn)
			continue
		}
		node := AssetTreeNode{
			Key: key, Parent: parentOf[key], Kind: n.Kind, Label: n.Label,
			AssetID: n.AssetID, CompanyID: n.CompanyID,
			Services: svc, Endpoints: ep,
			Matched: n.AssetID > 0 && (matchedIDs == nil || matchedIDs[n.AssetID]),
		}
		applyAssetFindingStats(&node, findingStats[key])
		if meta, ok := metaByID[n.AssetID]; ok {
			node.Status = meta.status
			node.LastSeen = meta.lastSeen
			if meta.segmentID > 0 {
				v := meta.segmentID
				node.SegmentID = &v
			}
			node.SegmentLabel = meta.segmentName
			node.SegmentLayer = meta.segmentZone
			if meta.pivotID > 0 {
				v := meta.pivotID
				node.ViaPivotID = &v
			}
			node.PivotKind = meta.pivotKind
			node.PivotStatus = meta.pivotStatus
			node.DetailKind = meta.detailKind
			node.OnlineStatus = meta.onlineStatus
			node.ActivityLevel = meta.activityLevel
			node.ActivityScore = meta.activityScore
			node.NetworkPosition = meta.networkPosition
			node.PrimaryCategoryID = meta.primaryCategoryID
			node.CategoryName = meta.categoryName
			node.PrivilegeCount = meta.privilegeCount
			node.FootholdCount = meta.footholdCount
			node.AccessPathCount = meta.accessPathCount
			node.PrivilegeSummary = truncateTreeSummary(meta.privilegeSummary, 90)
			node.Summary = assetTreeSummary(&node, byID[n.AssetID], meta)
		}
		out = append(out, node)
	}
	sortAssetTreeNodes(out)
	return &AssetTree{Nodes: out, Matched: matched, Total: len(byID)}, nil
}

// attachPivotNodes hangs each active pivot's internal network under its entry
// asset as a synthetic "内网" dropdown node. Internal roots reached through the
// pivot (via_pivot_id, or membership of the pivot's target segment) are
// re-parented under that node while their own IP → service → endpoint hierarchy
// stays intact. This turns "external entry → internal segment" into one visible
// branch instead of unrelated company-level roots.
func (d *DB) attachPivotNodes(
	nodes map[string]*FindingAssetNode,
	parentOf map[string]string,
	byID map[int64]*assetRow,
	metaByID map[int64]assetTreeMeta,
) (map[string]AssetTreeNode, error) {
	rows, err := d.Query(`
SELECT p.id, p.entry_asset_id, p.kind, p.status,
       COALESCE(p.target_cidr,''), COALESCE(seg.id,0),
       COALESCE(seg.label,''), COALESCE(seg.cidr,''), COALESCE(seg.layer,''),
       COALESCE(p.remote_host,''), COALESCE(p.remote_port,0), COALESCE(p.proxy_url,'')
FROM pivots p
LEFT JOIN network_segments seg
       ON seg.id = COALESCE(p.target_segment_id,
                            (SELECT s2.id FROM network_segments s2
                             WHERE s2.cidr = p.target_cidr LIMIT 1))
WHERE p.entry_asset_id IS NOT NULL AND p.status = 'active'
ORDER BY p.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]AssetTreeNode{}
	pivotNodeByID := map[int64]string{}
	// 同一分段可能有多条跳板:资产未带 via_pivot_id 时挂到最早登记的那条。
	segmentPivot := map[int64]string{}
	for rows.Next() {
		var pivotID, entryID, segID int64
		var kind, status, targetCIDR, segLabel, segCIDR, segLayer, remoteHost, proxyURL string
		var remotePort int
		if err := rows.Scan(&pivotID, &entryID, &kind, &status, &targetCIDR, &segID,
			&segLabel, &segCIDR, &segLayer, &remoteHost, &remotePort, &proxyURL); err != nil {
			return nil, err
		}
		entry, ok := byID[entryID]
		if !ok {
			continue
		}
		entryKey := assetKey(entryID)
		key := "p:" + strconv.FormatInt(pivotID, 10)
		label := pivotTreeLabel(segLabel, segCIDR, targetCIDR)
		summaryParts := []string{"经 " + entry.label()}
		if kind != "" {
			summaryParts = append(summaryParts, kind+" 隧道")
		}
		if proxyURL != "" {
			summaryParts = append(summaryParts, proxyURL)
		} else if remoteHost != "" {
			if remotePort > 0 {
				summaryParts = append(summaryParts, fmt.Sprintf("%s:%d", remoteHost, remotePort))
			} else {
				summaryParts = append(summaryParts, remoteHost)
			}
		}
		node := AssetTreeNode{
			Key: key, Parent: entryKey, Kind: "segment", Label: label,
			CompanyID: entry.companyID, PivotKind: kind, PivotStatus: status,
			NetworkPosition: "internal",
			Summary:         truncateTreeSummary(strings.Join(summaryParts, " · "), 240),
		}
		if segID > 0 {
			sid := segID
			node.SegmentID = &sid
		}
		pid := pivotID
		node.ViaPivotID = &pid
		node.SegmentLabel = segLabel
		node.SegmentLayer = segLayer

		nodes[key] = &FindingAssetNode{
			Key: key, Kind: "segment", Label: label,
			CompanyID: entry.companyID, Parent: entryKey,
		}
		parentOf[key] = entryKey
		out[key] = node
		pivotNodeByID[pivotID] = key
		if segID > 0 {
			if _, exists := segmentPivot[segID]; !exists {
				segmentPivot[segID] = key
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	linkedSegments := map[string]map[int64]bool{}
	for id, meta := range metaByID {
		key := assetKey(id)
		if parentOf[key] != "" {
			continue // 保留 IP→服务→接口等内部层级
		}
		// via_pivot_id 本身就证明该资产是经跳板到达的内网目标,即使位置投影
		// 还没回填也应按内网归组。
		if meta.networkPosition != "internal" && !strings.EqualFold(meta.segmentZone, "internal") && meta.pivotID == 0 {
			continue
		}
		target := ""
		if meta.pivotID > 0 {
			target = pivotNodeByID[meta.pivotID]
		}
		if target == "" && meta.segmentID > 0 {
			target = segmentPivot[meta.segmentID]
		}
		if target == "" || treeParentChainContains(target, key, parentOf) {
			continue
		}
		parentOf[key] = target
		if n := nodes[key]; n != nil {
			n.Parent = target
		}
		if meta.segmentID > 0 {
			if linkedSegments[target] == nil {
				linkedSegments[target] = map[int64]bool{}
			}
			linkedSegments[target][meta.segmentID] = true
		}
	}
	// 一条隧道可能带出多个子网(跳板登记的目标网段只是其一)。这时不能把
	// 单一段名/网段当作下拉标题,改为按实际归组的网段数展示。
	for key, segs := range linkedSegments {
		if len(segs) <= 1 {
			continue
		}
		pn := out[key]
		pn.Label = fmt.Sprintf("内网 · %d 个网段", len(segs))
		out[key] = pn
		if n := nodes[key]; n != nil {
			n.Label = pn.Label
		}
	}
	return out, nil
}

func pivotTreeLabel(segLabel, segCIDR, targetCIDR string) string {
	label := "内网"
	segLabel = strings.TrimSpace(segLabel)
	cidr := strings.TrimSpace(segCIDR)
	if cidr == "" {
		cidr = strings.TrimSpace(targetCIDR)
	}
	if segLabel != "" {
		label += " · " + segLabel
		if cidr != "" {
			label += " (" + cidr + ")"
		}
	} else if cidr != "" {
		label += " · " + cidr
	}
	return label
}

// treeParentChainContains reports whether want is target or one of its
// ancestors. Used to refuse re-parenting that would create a tree cycle.
func treeParentChainContains(target, want string, parentOf map[string]string) bool {
	seen := map[string]bool{}
	for p := target; p != "" && !seen[p]; p = parentOf[p] {
		if p == want {
			return true
		}
		seen[p] = true
	}
	return false
}

// assembleAssetLibraryNodes follows the findings tree shape but makes IP the
// preferred parent for services/endpoints that carry an IP. That is what makes
// "expand an IP → all its services → all endpoints" work even when the same
// service also has a domain name.
type assetFindingStats struct {
	total, critical, high, medium, low int
}

func applyAssetFindingStats(node *AssetTreeNode, st *assetFindingStats) {
	if node == nil || st == nil {
		return
	}
	node.Findings = st.total
	node.Critical = st.critical
	node.High = st.high
	node.Medium = st.medium
	node.Low = st.low
}

// loadAssetFindingStats aggregates still-relevant findings onto every asset-tree
// node and its ancestors. A finding anchored to several assets in the same
// subtree (e.g. IP + service) is counted once per node, so parent totals do not
// double-count it. Resolved/fixed/false-positive/ignored/duplicate findings are
// excluded: the badge answers "which targets currently have vulnerabilities".
func (d *DB) loadAssetFindingStats(
	nodes map[string]*FindingAssetNode,
	parentOf map[string]string,
) (map[string]*assetFindingStats, error) {
	rows, err := d.Query(`
SELECT COALESCE(f.severity,''), CAST(COALESCE(f.asset_ids,'[]') AS TEXT)
FROM findings f
WHERE json_valid(COALESCE(f.asset_ids,'[]'))
  AND json_array_length(COALESCE(f.asset_ids,'[]')) > 0
  AND COALESCE(f.status,'') NOT IN ('false_positive','ignored','duplicate','resolved','fixed')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := map[string]*assetFindingStats{}
	for rows.Next() {
		var severity, aidsJSON string
		if err := rows.Scan(&severity, &aidsJSON); err != nil {
			return nil, err
		}
		var ids []int64
		if err := json.Unmarshal([]byte(aidsJSON), &ids); err != nil {
			continue
		}
		touched := map[string]bool{}
		for _, id := range ids {
			if id <= 0 {
				continue
			}
			key := assetKey(id)
			if nodes[key] == nil {
				continue
			}
			for k := key; k != "" && !touched[k]; k = parentOf[k] {
				touched[k] = true
			}
		}
		for key := range touched {
			st := stats[key]
			if st == nil {
				st = &assetFindingStats{}
				stats[key] = st
			}
			st.total++
			switch severity {
			case "critical":
				st.critical++
			case "high":
				st.high++
			case "medium":
				st.medium++
			case "low":
				st.low++
			}
		}
	}
	return stats, rows.Err()
}

func assembleAssetLibraryNodes(byID map[int64]*assetRow) (map[string]*FindingAssetNode, map[string]string) {
	nodes := map[string]*FindingAssetNode{}
	parentOf := map[string]string{}
	rootByDomain := map[string]string{}
	subByDomain := map[string]string{}
	ipByAddr := map[string]string{}
	svcByHost := map[string]string{}
	svcByHostPort := map[string]string{}

	for _, a := range byID {
		key := assetKey(a.id)
		nodes[key] = &FindingAssetNode{Key: key, Kind: a.kind, Label: a.label(), AssetID: a.id, CompanyID: a.companyID}
		switch a.kind {
		case "root_domain":
			if a.domain != "" {
				rootByDomain[a.domain] = key
			}
		case "subdomain":
			if a.domain != "" {
				subByDomain[a.domain] = key
			}
		case "ip":
			if a.ip != "" {
				ipByAddr[a.ip] = key
			}
		case "service":
			if host, port := a.hostPort(); host != "" {
				svcByHost[host] = key
				svcByHostPort[host+"|"+strconv.Itoa(port)] = key
			}
		}
	}
	for _, a := range byID {
		if a.kind != "subdomain" || a.rootDomain == "" {
			continue
		}
		if _, ok := rootByDomain[a.rootDomain]; ok {
			continue
		}
		key := "r:" + a.rootDomain
		nodes[key] = &FindingAssetNode{Key: key, Kind: "root_domain", Label: a.rootDomain}
		rootByDomain[a.rootDomain] = key
	}
	firstOf := func(keys ...string) string {
		for _, k := range keys {
			if k != "" {
				if _, ok := nodes[k]; ok {
					return k
				}
			}
		}
		return ""
	}
	for _, a := range byID {
		key := assetKey(a.id)
		host, port := a.hostPort()
		var parent string
		switch a.kind {
		case "subdomain":
			parent = firstOf(rootByDomain[a.rootDomain])
		case "service":
			// IP first: an IP-centric tree keeps every service reachable by
			// expanding the host IP; domain-only services fall back to the
			// subdomain/root hierarchy.
			parent = firstOf(ipByAddr[a.ip], ipByAddr[host], subByDomain[a.domain], subByDomain[host], rootByDomain[a.rootDomain], rootByDomain[host])
		case "endpoint":
			parent = firstOf(svcByHostPort[host+"|"+strconv.Itoa(port)], svcByHost[host],
				ipByAddr[a.ip], ipByAddr[host], subByDomain[host], subByDomain[a.domain],
				rootByDomain[a.rootDomain], rootByDomain[host])
		}
		if parent != "" && parent != key {
			parentOf[key] = parent
			nodes[key].Parent = parent
		}
	}
	return nodes, parentOf
}

func (d *DB) assetIDsMatching(dsl, typ string) (map[int64]bool, error) {
	node, err := ParseDSL(dsl)
	if err != nil {
		return nil, err
	}
	where, args, err := buildDSLWhere(node)
	if err != nil {
		return nil, err
	}
	q := `SELECT id FROM assets WHERE (` + where + `)`
	if typ != "" {
		args = append(args, typ)
		q += fmt.Sprintf(` AND type = ?%d`, len(args))
	}
	rows, err := d.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

func sortAssetTreeNodes(nodes []AssetTreeNode) {
	rank := map[string]int{
		"company": 0, "root_domain": 1, "ip": 1, "app": 1, "segment": 1,
		"subdomain": 2, "service": 3, "endpoint": 4,
	}
	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := nodes[i], nodes[j]
		if a.Parent != b.Parent {
			return a.Parent < b.Parent
		}
		if rank[a.Kind] != rank[b.Kind] {
			return rank[a.Kind] < rank[b.Kind]
		}
		// 同一父节点下先把有漏洞的目标排到前面,便于快速定位。
		if a.Findings != b.Findings {
			return a.Findings > b.Findings
		}
		return a.Label < b.Label
	})
}

// assetTreeSummary builds the compact secondary line shown beside a tree row.
// It stays type-specific and bounded so the payload/DOM do not grow with every
// JSON column.
func assetTreeSummary(node *AssetTreeNode, a *assetRow, meta assetTreeMeta) string {
	if node == nil {
		return ""
	}
	parts := make([]string, 0, 6)
	add := func(v string) {
		v = strings.TrimSpace(v)
		if v != "" {
			parts = append(parts, v)
		}
	}
	switch node.Kind {
	case "root_domain":
		add(meta.icp)
	case "subdomain":
		if a != nil && a.rootDomain != "" && a.rootDomain != a.domain {
			add("根域 " + a.rootDomain)
		}
		if meta.recordType != "" {
			values := jsonStrings(meta.recordValue)
			if len(values) > 3 {
				values = values[:3]
			}
			rec := meta.recordType
			if len(values) > 0 {
				rec += " " + strings.Join(values, ", ")
			}
			add(rec)
		}
	case "ip":
		add(meta.cSegment)
		if ports := jsonPorts(meta.openPorts); len(ports) > 0 {
			if len(ports) > 8 {
				ports = ports[:8]
			}
			add("端口 " + strings.Join(ports, ", "))
		}
		if n := len(jsonStrings(meta.boundDomains)); n > 0 {
			add(fmt.Sprintf("绑定域名 %d", n))
		}
	case "app":
		add(meta.bundleID)
		add(meta.categoryName)
		add(meta.appICP)
	case "service":
		if a != nil {
			if a.url != "" && a.url != node.Label {
				add(a.url)
			}
			host := a.domain
			if host == "" {
				host = a.ip
			}
			if host != "" && !strings.Contains(node.Label, host) {
				add(host)
			}
			if a.port > 0 {
				add("端口 " + strconv.Itoa(a.port))
			}
		}
		if meta.statusCode > 0 {
			add("HTTP " + strconv.Itoa(meta.statusCode))
		}
		add(meta.pageTitle)
		if tech := jsonStrings(meta.technologies); len(tech) > 0 {
			if len(tech) > 4 {
				tech = tech[:4]
			}
			add(strings.Join(tech, "/"))
		}
	case "endpoint":
		if a != nil && a.url != "" && a.url != node.Label {
			add(a.url)
		}
		if n := jsonLen(meta.params); n > 0 {
			add(fmt.Sprintf("参数 %d", n))
		}
	}
	return truncateTreeSummary(strings.Join(parts, " · "), 240)
}

func jsonStrings(raw string) []string {
	if raw == "" {
		return nil
	}
	var out []string
	if json.Unmarshal([]byte(raw), &out) != nil {
		return nil
	}
	return out
}

func jsonPorts(raw string) []string {
	if raw == "" {
		return nil
	}
	var items []PortService
	if json.Unmarshal([]byte(raw), &items) != nil {
		return nil
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		if item.Port <= 0 {
			continue
		}
		if item.Service != "" {
			out = append(out, fmt.Sprintf("%d/%s", item.Port, item.Service))
		} else {
			out = append(out, strconv.Itoa(item.Port))
		}
	}
	return out
}

func jsonLen(raw string) int {
	if raw == "" {
		return 0
	}
	var items []any
	if json.Unmarshal([]byte(raw), &items) != nil {
		return 0
	}
	return len(items)
}

func truncateTreeSummary(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	return string([]rune(s)[:maxRunes]) + "…"
}
