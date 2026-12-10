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
