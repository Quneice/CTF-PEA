package db

import (
	"strconv"
	"strings"
	"testing"
)

func TestBuildAssetTreeIPHierarchyAndNetwork(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()

	if _, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: "example.com", ICP: "京ICP备123号"}); err != nil {
		t.Fatal(err)
	}
	if _, err := as.UpsertSubdomain(UpsertSubdomainReq{
		Domain: "api.example.com", RecordType: "A", RecordValue: []string{"10.1.2.3"},
	}); err != nil {
		t.Fatal(err)
	}
	ipID, err := as.UpsertIP(UpsertIPReq{IP: "10.1.2.3"})
	if err != nil {
		t.Fatal(err)
	}
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://api.example.com:8443/admin", IP: "10.1.2.3",
	})
	if err != nil {
		t.Fatal(err)
	}
	epID, err := as.UpsertEndpoint(UpsertEndpointReq{
		URL: "https://api.example.com:8443/admin/users", Method: "GET", IP: "10.1.2.3",
	})
	if err != nil {
		t.Fatal(err)
	}
	segID, err := as.Network().UpsertSegment(SegmentReq{
		CIDR: "10.1.2.0/24", Label: "办公内网", Layer: "internal",
	})
	if err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("tree test", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := as.Network().CreatePivot(PivotReq{
		TaskID: task.ID, Kind: "socks5", ProxyURL: "socks5://127.0.0.1:1080",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.Network().SetAssetNetwork(ipID, &segID, &pivotID); err != nil {
		t.Fatal(err)
	}

	tree, err := d.BuildAssetTree("", "ip")
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]AssetTreeNode{}
	for _, n := range tree.Nodes {
		byKey[n.Key] = n
	}
	ip := byKey[assetKey(ipID)]
	if ip.Kind != "ip" || ip.SegmentLabel != "办公内网" || ip.SegmentLayer != "internal" || ip.PivotKind != "socks5" {
		t.Fatalf("ip node = %+v", ip)
	}
	if parent := byKey[assetKey(svcID)].Parent; parent != assetKey(ipID) {
		t.Fatalf("service parent = %q, want %q", parent, assetKey(ipID))
	}
	if parent := byKey[assetKey(epID)].Parent; parent != assetKey(svcID) {
		t.Fatalf("endpoint parent = %q, want %q", parent, assetKey(svcID))
	}
	if byKey[assetKey(ipID)].Services == 0 || byKey[assetKey(ipID)].Endpoints == 0 {
		t.Fatalf("subtree counts = %+v", byKey[assetKey(ipID)])
	}
	if ip.Summary == "" || !strings.Contains(ip.Summary, "端口") {
		t.Fatalf("ip summary = %q", ip.Summary)
	}
	svc := byKey[assetKey(svcID)]
	if !strings.Contains(svc.Summary, "8443") {
		t.Fatalf("service summary = %q", svc.Summary)
	}
	for _, n := range tree.Nodes {
		if n.Kind == "subdomain" && (!strings.Contains(n.Summary, "根域 example.com") || !strings.Contains(n.Summary, "A 10.1.2.3")) {
			t.Fatalf("subdomain summary = %q", n.Summary)
		}
		if n.Kind == "root_domain" && !strings.Contains(n.Summary, "京ICP备123号") {
			t.Fatalf("root summary = %q", n.Summary)
		}
	}

	// A DSL filter narrows the visible set to matching assets + ancestors.
	tree, err = d.BuildAssetTree(`segment_id=`+strconv.FormatInt(segID, 10), "")
	if err != nil {
		t.Fatal(err)
	}
	foundIP := false
	for _, n := range tree.Nodes {
		if n.Key == assetKey(ipID) {
			foundIP = true
		}
		if n.Key == assetKey(svcID) || n.Key == assetKey(epID) {
			t.Fatalf("filtered tree leaked non-matching child %+v", n)
		}
	}
	if !foundIP {
		t.Fatal("segment filter should keep the matching IP")
	}
}

// 资产树节点应带漏洞聚合：同一 finding 挂 IP+服务时只计一次，严重度分桶，
// 已标记误报的 finding 不计入。
func TestBuildAssetTreeAggregatesFindings(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()

	ipID, err := as.UpsertIP(UpsertIPReq{IP: "121.229.168.64"})
	if err != nil {
		t.Fatal(err)
	}
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://121.229.168.64:8280/cpasm4", IP: "121.229.168.64",
	})
	if err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("finding tree test", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "rce", "CPAS RCE", "critical", "s", "e", "worker", []int64{ipID, svcID}); err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "upload", "CPAS upload", "medium", "s", "e", "worker", []int64{svcID}); err != nil {
		t.Fatal(err)
	}
	fpID, err := d.AddFinding(task.ID, 0, "fp", "false positive", "high", "s", "e", "worker", []int64{svcID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`UPDATE findings SET status='false_positive' WHERE id=?1`, fpID); err != nil {
		t.Fatal(err)
	}

	tree, err := d.BuildAssetTree("", "")
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]AssetTreeNode{}
	for _, n := range tree.Nodes {
		byKey[n.Key] = n
	}
	ip := byKey[assetKey(ipID)]
	if ip.Findings != 2 || ip.Critical != 1 || ip.Medium != 1 || ip.High != 0 {
		t.Fatalf("ip findings = %+v, want total=2 critical=1 medium=1", ip)
	}
	svc := byKey[assetKey(svcID)]
	if svc.Findings != 2 || svc.Critical != 1 || svc.Medium != 1 {
		t.Fatalf("service findings = %+v, want total=2 critical=1 medium=1", svc)
	}
}

func TestBuildAssetTreeNestsInternalNetworkUnderPivotEntry(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	entryID, err := as.UpsertIP(UpsertIPReq{IP: "203.0.113.10"})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.Network().SetAssetNetworkPosition(entryID, "external"); err != nil {
		t.Fatal(err)
	}
	internalIPID, err := as.UpsertIP(UpsertIPReq{IP: "10.20.30.40"})
	if err != nil {
		t.Fatal(err)
	}
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{URL: "http://10.20.30.40:8080"})
	if err != nil {
		t.Fatal(err)
	}
	epID, err := as.UpsertEndpoint(UpsertEndpointReq{URL: "http://10.20.30.40:8080/admin", Method: "GET"})
	if err != nil {
		t.Fatal(err)
	}
	segID, err := as.Network().UpsertSegment(SegmentReq{
		CIDR: "10.20.30.0/24", Label: "生产内网", Layer: "internal",
	})
	if err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("pivot tree test", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := as.Network().CreatePivot(PivotReq{
		TaskID: task.ID, EntryAssetID: &entryID, Kind: "socks5",
		ProxyURL: "socks5://127.0.0.1:1080", TargetCIDR: "10.20.30.0/24",
		TargetSegmentID: &segID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.Network().SetAssetNetwork(internalIPID, &segID, &pivotID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "ssrf", "internal SSRF", "high", "s", "e", "worker", []int64{internalIPID}); err != nil {
		t.Fatal(err)
	}

	tree, err := d.BuildAssetTree("", "")
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]AssetTreeNode{}
	for _, n := range tree.Nodes {
		byKey[n.Key] = n
	}
	pivotKey := "p:" + strconv.FormatInt(pivotID, 10)
	pn, ok := byKey[pivotKey]
	if !ok {
		t.Fatalf("pivot dropdown node %q missing", pivotKey)
	}
	if pn.Kind != "segment" || pn.Parent != assetKey(entryID) {
		t.Fatalf("pivot node = %+v, want segment under entry %s", pn, assetKey(entryID))
	}
	if !strings.Contains(pn.Label, "内网") || !strings.Contains(pn.Label, "生产内网") || !strings.Contains(pn.Label, "10.20.30.0/24") {
		t.Fatalf("pivot label = %q", pn.Label)
	}
	if pn.SegmentID == nil || *pn.SegmentID != segID || pn.SegmentLayer != "internal" {
		t.Fatalf("pivot segment linkage = %+v", pn)
	}
	if pn.ViaPivotID == nil || *pn.ViaPivotID != pivotID || pn.PivotKind != "socks5" {
		t.Fatalf("pivot linkage = %+v", pn)
	}
	if pn.NetworkPosition != "internal" {
		t.Fatalf("pivot network position = %q", pn.NetworkPosition)
	}
	if !strings.Contains(pn.Summary, "203.0.113.10") || !strings.Contains(pn.Summary, "socks5") {
		t.Fatalf("pivot summary = %q", pn.Summary)
	}
	if got := byKey[assetKey(internalIPID)].Parent; got != pivotKey {
		t.Fatalf("internal ip parent = %q, want pivot %q", got, pivotKey)
	}
	if !treeHasAncestor(byKey, assetKey(svcID), assetKey(internalIPID)) {
		t.Fatalf("internal service is not under the internal ip: %+v", byKey[assetKey(svcID)])
	}
	if !treeHasAncestor(byKey, assetKey(epID), assetKey(internalIPID)) {
		t.Fatalf("internal endpoint is not under the internal ip: %+v", byKey[assetKey(epID)])
	}
	if pn.Services == 0 || pn.Endpoints != 1 {
		t.Fatalf("pivot subtree counts = %+v", pn)
	}
	// 合成的内网节点也要带子树漏洞聚合,否则「仅有漏洞」会把整条内网分支过滤掉。
	if pn.Findings != 1 || pn.High != 1 {
		t.Fatalf("pivot findings = %+v, want total=1 high=1", pn)
	}

	// 筛选内部 IP 时,入口与内网下拉作为祖先保留,未命中的内部服务不泄漏。
	filtered, err := d.BuildAssetTree(`ip=="10.20.30.40"`, "")
	if err != nil {
		t.Fatal(err)
	}
	filteredByKey := map[string]AssetTreeNode{}
	for _, n := range filtered.Nodes {
		filteredByKey[n.Key] = n
	}
	if _, ok := filteredByKey[pivotKey]; !ok {
		t.Fatal("filtered tree lost the internal-network ancestor")
	}
	if _, ok := filteredByKey[assetKey(entryID)]; !ok {
		t.Fatal("filtered tree lost the external entry ancestor")
	}
	if _, ok := filteredByKey[assetKey(svcID)]; ok {
		t.Fatal("filtered tree leaked a non-matching internal service")
	}
}

func TestBuildAssetTreePivotLabelCountsMultipleSegments(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	entryID, err := as.UpsertIP(UpsertIPReq{IP: "198.51.100.7"})
	if err != nil {
		t.Fatal(err)
	}
	seg1, err := as.Network().UpsertSegment(SegmentReq{CIDR: "172.19.0.0/24", Label: "子网一", Layer: "internal"})
	if err != nil {
		t.Fatal(err)
	}
	seg2, err := as.Network().UpsertSegment(SegmentReq{CIDR: "172.20.0.0/24", Label: "子网二", Layer: "internal"})
	if err != nil {
		t.Fatal(err)
	}
	ip1, err := as.UpsertIP(UpsertIPReq{IP: "172.19.0.2"})
	if err != nil {
		t.Fatal(err)
	}
	ip2, err := as.UpsertIP(UpsertIPReq{IP: "172.20.0.3"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("pivot multi segment", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	pivotID, err := as.Network().CreatePivot(PivotReq{
		TaskID: task.ID, EntryAssetID: &entryID, Kind: "tunnel",
		TargetCIDR: "172.19.0.0/24", TargetSegmentID: &seg1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := as.Network().SetAssetNetwork(ip1, &seg1, &pivotID); err != nil {
		t.Fatal(err)
	}
	if err := as.Network().SetAssetNetwork(ip2, &seg2, &pivotID); err != nil {
		t.Fatal(err)
	}

	tree, err := d.BuildAssetTree("", "")
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]AssetTreeNode{}
	for _, n := range tree.Nodes {
		byKey[n.Key] = n
	}
	pivotKey := "p:" + strconv.FormatInt(pivotID, 10)
	if got := byKey[pivotKey].Label; got != "内网 · 2 个网段" {
		t.Fatalf("multi-segment pivot label = %q", got)
	}
	for _, id := range []int64{ip1, ip2} {
		if got := byKey[assetKey(id)].Parent; got != pivotKey {
			t.Fatalf("internal ip %d parent = %q, want %q", id, got, pivotKey)
		}
	}
}

func treeHasAncestor(byKey map[string]AssetTreeNode, key, want string) bool {
	seen := map[string]bool{}
	for k := key; k != "" && !seen[k]; k = byKey[k].Parent {
		if k == want {
			return true
		}
		seen[k] = true
	}
	return false
}

func TestBuildAssetTreeMarksFilteredMatches(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	if _, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: "example.com"}); err != nil {
		t.Fatal(err)
	}
	if _, err := as.UpsertSubdomain(UpsertSubdomainReq{Domain: "app.marks.example.com"}); err != nil {
		t.Fatal(err)
	}
	svcID, err := as.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://app.marks.example.com"})
	if err != nil {
		t.Fatal(err)
	}

	typed, err := d.BuildAssetTree("", "root_domain")
	if err != nil {
		t.Fatal(err)
	}
	foundRoot, foundSvc := false, false
	for _, n := range typed.Nodes {
		if n.Kind == "root_domain" && n.AssetID > 0 {
			foundRoot = true
			if !n.Matched {
				t.Fatalf("type-filtered root should be marked matched: %+v", n)
			}
		}
		if n.Kind == "service" && n.AssetID == svcID {
			foundSvc = true
			if n.Matched {
				t.Fatalf("structural descendant must not be marked matched: %+v", n)
			}
		}
	}
	if !foundRoot || !foundSvc {
		t.Fatalf("tree missing nodes: root=%v service=%v", foundRoot, foundSvc)
	}

	filtered, err := d.BuildAssetTree(`domain==app.marks.example.com`, "")
	if err != nil {
		t.Fatal(err)
	}
	svcMatched, rootMatched, subMatched := false, false, false
	for _, n := range filtered.Nodes {
		switch n.Kind {
		case "service":
			if n.AssetID == svcID {
				svcMatched = n.Matched
			}
		case "subdomain":
			subMatched = n.Matched
		case "root_domain":
			if n.AssetID > 0 {
				rootMatched = n.Matched
			}
		}
	}
	if !svcMatched || !subMatched {
		t.Fatalf("DSL matches not marked: service=%v subdomain=%v", svcMatched, subMatched)
	}
	if rootMatched {
		t.Fatal("ancestor shown for context must not be marked matched")
	}
}

func TestBuildAssetTreePrivilegeSummary(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	ipID, err := as.UpsertIP(UpsertIPReq{IP: "10.77.66.55"})
	if err != nil {
		t.Fatal(err)
	}
	tree, err := d.BuildAssetTree("", "ip")
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range tree.Nodes {
		if n.AssetID == ipID && n.PrivilegeSummary != "" {
			t.Fatalf("no privilege yet, summary = %q", n.PrivilegeSummary)
		}
	}
	task, err := d.CreateTask("权限摘要测试", "测试目标", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := as.UpsertAssetPrivilege(AssetPrivilegeInput{
		TaskID: task.ID, AssetID: ipID, Account: "root", PrivilegeLevel: "root",
		AccessMethod: "ssh(定时任务 RCE)", Status: "active",
	}); err != nil {
		t.Fatal(err)
	}
	tree, err = d.BuildAssetTree("", "ip")
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, n := range tree.Nodes {
		if n.AssetID != ipID {
			continue
		}
		found = true
		if !strings.Contains(n.PrivilegeSummary, "root") || !strings.Contains(n.PrivilegeSummary, "RCE") {
			t.Fatalf("privilege summary = %q, want account/level/method", n.PrivilegeSummary)
		}
	}
	if !found {
		t.Fatal("ip node missing from tree")
	}
}
