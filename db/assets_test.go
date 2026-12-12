package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// testSetup opens a DB and returns both stores. Skips if no PG.
func testSetup(t *testing.T) (*DB, *AssetStore, *CompanyStore) {
	t.Helper()
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	return d, d.Assets(), d.Companies()
}

// deleteAsset removes one v2 asset by id.
func deleteAsset(d *DB, id int64) {
	d.Exec(`DELETE FROM assets WHERE id = ?1`, id)
}

// =====================================================================
// RootDomain
// =====================================================================

func TestUpsertRootDomain(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "roottest.io", ICP: "A12345", TaskID: 1})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id1)
	if id1 == 0 {
		t.Fatal("expected non-zero id")
	}

	// upsert again — same id (dedup), ICP preserved
	id2, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "roottest.io", TaskID: 2})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("dedup failed: %d != %d", id2, id1)
	}

	// task_ids should now contain both 1 and 2
	var taskIDs []byte
	d.QueryRow(`SELECT task_ids FROM assets WHERE id = ?1`, id1).Scan(&taskIDs)

	// ICP should still be set (COALESCE keeps existing)
	var icp *string
	d.QueryRow(`SELECT icp FROM assets WHERE id = ?1`, id1).Scan(&icp)
	if icp == nil || *icp != "A12345" {
		t.Errorf("ICP not preserved: %v", icp)
	}
}

func TestUpsertRootDomainEmpty(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	_, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: ""})
	if err == nil {
		t.Error("expected error for empty domain")
	}
}

// =====================================================================
// IP
// =====================================================================

func TestUpsertIP(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertIP(UpsertIPReq{
		IP:        "192.168.10.5",
		OpenPorts: []PortService{{Port: 22, Service: "ssh"}, {Port: 80, Service: "http"}},
		TaskID:    1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id1)

	// c_segment should be 192.168.10.0/24
	var cseg *string
	d.QueryRow(`SELECT CAST(c_segment AS TEXT) FROM assets WHERE id = ?1`, id1).Scan(&cseg)
	if cseg == nil || *cseg != "192.168.10.0/24" {
		t.Errorf("c_segment: want 192.168.10.0/24, got %v", cseg)
	}

	// append another port via UpsertIP (merge)
	id2, err := av2.UpsertIP(UpsertIPReq{
		IP:        "192.168.10.5",
		OpenPorts: []PortService{{Port: 443, Service: "https"}},
		TaskID:    2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("dedup failed: %d != %d", id2, id1)
	}

	// verify all 3 ports present
	var cnt int
	d.QueryRow(`SELECT json_array_length(open_ports) FROM assets WHERE id = ?1`, id1).Scan(&cnt)
	if cnt != 3 {
		t.Errorf("open_ports merge: want 3 ports, got %d", cnt)
	}
}

func TestUpsertIPBoundDomains(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertIP(UpsertIPReq{
		IP:           "10.1.2.3",
		BoundDomains: []string{"a.example.com"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	// append a second domain
	id2, err := av2.UpsertIP(UpsertIPReq{
		IP:           "10.1.2.3",
		BoundDomains: []string{"b.example.com"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id {
		t.Errorf("dedup failed: %d != %d", id2, id)
	}

	var cnt int
	d.QueryRow(`SELECT json_array_length(bound_domains) FROM assets WHERE id = ?1`, id).Scan(&cnt)
	if cnt != 2 {
		t.Errorf("bound_domains merge: want 2, got %d", cnt)
	}
}

func TestAppendIPPort(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertIP(UpsertIPReq{IP: "10.9.8.7"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	if err := av2.AppendIPPort("10.9.8.7", 3306, "mysql"); err != nil {
		t.Fatal(err)
	}
	if err := av2.AppendIPPort("10.9.8.7", 22, "ssh"); err != nil {
		t.Fatal(err)
	}

	var cnt int
	d.QueryRow(`SELECT json_array_length(open_ports) FROM assets WHERE id = ?1`, id).Scan(&cnt)
	if cnt != 2 {
		t.Errorf("AppendIPPort: want 2 ports, got %d", cnt)
	}
}

// =====================================================================
// Subdomain
// =====================================================================

func TestUpsertSubdomain(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertSubdomain(UpsertSubdomainReq{
		Domain:      "sub.subdtest.com",
		RecordType:  "A",
		RecordValue: []string{"1.2.3.4"},
		ICP:         "B99",
		TaskID:      1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE domain IN ('sub.subdtest.com', 'subdtest.com') OR ip = '1.2.3.4'`)

	if id == 0 {
		t.Fatal("expected non-zero id")
	}

	// verify root_domain auto-populated
	var rootDomain string
	d.QueryRow(`SELECT COALESCE(root_domain,'') FROM assets WHERE id = ?1`, id).Scan(&rootDomain)
	if rootDomain != "subdtest.com" {
		t.Errorf("root_domain: want subdtest.com, got %q", rootDomain)
	}

	// side effect: root domain asset should exist
	var rootCnt int
	d.QueryRow(`SELECT COUNT(*) FROM assets WHERE type = 'root_domain' AND domain = 'subdtest.com'`).Scan(&rootCnt)
	if rootCnt != 1 {
		t.Error("side-effect root domain not created")
	}

	// side effect: IP asset with bound_domain
	var ipCnt int
	d.QueryRow(`SELECT COUNT(*) FROM assets WHERE type = 'ip' AND ip = '1.2.3.4'`).Scan(&ipCnt)
	if ipCnt != 1 {
		t.Error("side-effect IP asset not created")
	}
}

func TestUpsertSubdomainDedup(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "dedup.subdtest2.net", RecordType: "A", RecordValue: []string{"5.5.5.5"}})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE domain IN ('dedup.subdtest2.net', 'subdtest2.net') OR ip = '5.5.5.5'`)

	id2, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "dedup.subdtest2.net", RecordType: "A", RecordValue: []string{"5.5.5.5"}})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("subdomain dedup failed: %d vs %d", id2, id1)
	}
}

// =====================================================================
// App
// =====================================================================

func TestUpsertAppByBundle(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertApp(UpsertAppReq{Name: "MyApp", BundleID: "com.example.myapp", Category: "tools"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id1)

	// dedup by bundle
	id2, err := av2.UpsertApp(UpsertAppReq{Name: "MyApp Updated", BundleID: "com.example.myapp"})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("app bundle dedup failed: %d vs %d", id2, id1)
	}
}

func TestUpsertAppByName(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertApp(UpsertAppReq{Name: "UniqueAppNoBundle", Category: "utility"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id1)

	id2, err := av2.UpsertApp(UpsertAppReq{Name: "UniqueAppNoBundle"})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("app name dedup failed: %d vs %d", id2, id1)
	}
}

// =====================================================================
// HTTPService
// =====================================================================

func TestUpsertHTTPService(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	sc := 200
	cl := int64(1024)
	id1, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{
		URL:           "https://www.httptest.example.com/",
		Technologies:  []string{"nginx", "vue"},
		StatusCode:    &sc,
		ContentLength: &cl,
		PageTitle:     "Test Site",
		TaskID:        1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE url = 'https://www.httptest.example.com' OR domain = 'www.httptest.example.com' OR domain = 'httptest.example.com'`)

	if id1 == 0 {
		t.Fatal("expected non-zero id")
	}

	// verify technology was stored
	var techCnt int
	d.QueryRow(`SELECT json_array_length(technologies) FROM assets WHERE id = ?1`, id1).Scan(&techCnt)
	if techCnt != 2 {
		t.Errorf("technologies: want 2, got %d", techCnt)
	}

	// upsert again with additional tech → should merge (append)
	id2, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{
		URL:          "https://www.httptest.example.com/",
		Technologies: []string{"react", "webpack"},
		TaskID:       2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("http service dedup failed: %d vs %d", id2, id1)
	}

	d.QueryRow(`SELECT json_array_length(technologies) FROM assets WHERE id = ?1`, id1).Scan(&techCnt)
	if techCnt != 4 {
		t.Errorf("technologies merge: want 4, got %d", techCnt)
	}
}

func TestUpsertHTTPServiceAuthAppend(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	auth1 := []map[string]any{{"type": "basic", "username": "admin", "password": "pass"}}
	id1, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{
		URL:    "http://authtest.example.org/",
		Auth:   auth1,
		TaskID: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE url = 'http://authtest.example.org' OR domain IN ('authtest.example.org', 'example.org')`)

	auth2 := []map[string]any{{"type": "bearer", "token": "tok123"}}
	id2, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{
		URL:    "http://authtest.example.org/",
		Auth:   auth2,
		TaskID: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("dedup failed: %d vs %d", id2, id1)
	}

	// auth should have 2 items now
	var authCnt int
	d.QueryRow(`SELECT json_array_length(auth) FROM assets WHERE id = ?1`, id1).Scan(&authCnt)
	if authCnt != 2 {
		t.Errorf("auth append: want 2, got %d", authCnt)
	}
}

// =====================================================================
// OtherService
// =====================================================================

func TestUpsertOtherService(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id1, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		IP:          "172.16.0.1",
		Port:        22,
		ServiceName: "ssh",
		TaskID:      1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE (type = 'service' AND service_name = 'ssh' AND ip = '172.16.0.1') OR (type = 'ip' AND ip = '172.16.0.1')`)

	if id1 == 0 {
		t.Fatal("expected non-zero id")
	}

	// dedup
	id2, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		IP:          "172.16.0.1",
		Port:        22,
		ServiceName: "ssh",
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("other service dedup failed: %d vs %d", id2, id1)
	}

	// side-effect: IP asset should have port 22 in open_ports
	var cnt int
	d.QueryRow(`SELECT json_array_length(open_ports) FROM assets WHERE type='ip' AND ip='172.16.0.1'`).Scan(&cnt)
	if cnt == 0 {
		t.Error("side-effect: IP open_ports not populated")
	}
}

func TestUpsertOtherServiceAuthAppend(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	auth1 := []map[string]any{{"username": "admin", "password": "secret"}}
	id1, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		IP:          "10.5.5.5",
		Port:        3306,
		ServiceName: "mysql",
		Auth:        auth1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE (type = 'service' AND ip = '10.5.5.5') OR (type = 'ip' AND ip = '10.5.5.5')`)

	auth2 := []map[string]any{{"username": "root", "password": "root"}}
	id2, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		IP:          "10.5.5.5",
		Port:        3306,
		ServiceName: "mysql",
		Auth:        auth2,
	})
	if err != nil || id2 != id1 {
		t.Fatalf("dedup or error: %v, ids %d vs %d", err, id2, id1)
	}

	var authCnt int
	d.QueryRow(`SELECT json_array_length(auth) FROM assets WHERE id = ?1`, id1).Scan(&authCnt)
	if authCnt != 2 {
		t.Errorf("auth append: want 2, got %d", authCnt)
	}
}

// =====================================================================
// Endpoint
// =====================================================================

func TestUpsertEndpoint(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	params1 := []map[string]any{{"location": "query", "name": "id", "value": "1"}}
	id1, err := av2.UpsertEndpoint(UpsertEndpointReq{
		URL:    "https://api.eptest.com/users?id=1",
		Method: "GET",
		Params: params1,
		TaskID: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE url LIKE '%eptest.com%' OR domain IN ('api.eptest.com', 'eptest.com')`)

	if id1 == 0 {
		t.Fatal("expected non-zero id")
	}

	// dedup (same URL + method = same endpoint)
	id2, err := av2.UpsertEndpoint(UpsertEndpointReq{
		URL:    "https://api.eptest.com/users?id=1",
		Method: "GET",
		Params: []map[string]any{{"location": "query", "name": "filter", "value": "active"}},
		TaskID: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != id1 {
		t.Errorf("endpoint dedup failed: %d vs %d", id2, id1)
	}

	// params should be merged (2 distinct params)
	var paramCnt int
	d.QueryRow(`SELECT json_array_length(params) FROM assets WHERE id = ?1`, id1).Scan(&paramCnt)
	if paramCnt != 2 {
		t.Errorf("params merge: want 2, got %d", paramCnt)
	}
}

func TestUpsertEndpointRequiredFields(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	_, err := av2.UpsertEndpoint(UpsertEndpointReq{URL: "", Method: "GET"})
	if err == nil {
		t.Error("expected error for empty URL")
	}

	_, err = av2.UpsertEndpoint(UpsertEndpointReq{URL: "https://example.com/", Method: ""})
	if err == nil {
		t.Error("expected error for empty method")
	}
}

// =====================================================================
// Query helpers
// =====================================================================

func TestQueryByType(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "querytest.example.net"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	assets, err := av2.QueryByType("root_domain", 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range assets {
		if a.ID == id {
			found = true
		}
	}
	if !found {
		t.Error("QueryByType: inserted asset not found")
	}
}

// TestDeleteByTaskID: 独有资产被删,与其他任务共享的资产仅解除关联(保留),host 反查正确。
func TestDeleteByTaskID(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	const taskA = int64(90001)
	const taskB = int64(90002)
	// solo:仅属 taskA
	solo, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "solo-del.test", TaskID: taskA})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, solo)
	// shared:先 taskA 再 taskB → task_ids={A,B}
	shared, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "shared-del.test", TaskID: taskA})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, shared)
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "shared-del.test", TaskID: taskB}); err != nil {
		t.Fatal(err)
	}

	// host 反查(删资产前):应含两个域名
	hosts, err := av2.HostsByTask(taskA)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(hosts, "solo-del.test") || !slices.Contains(hosts, "shared-del.test") {
		t.Fatalf("HostsByTask 缺 host: %v", hosts)
	}

	n, err := av2.DeleteByTaskID(taskA)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("DeleteByTaskID: 应删 1 个独有资产,实删 %d", n)
	}
	// solo 已删
	if a, _ := av2.GetByIDs([]int64{solo}); len(a) != 0 {
		t.Fatalf("solo 资产应被删除")
	}
	// shared 保留,且 task_ids 只剩 taskB
	sa, _ := av2.GetByIDs([]int64{shared})
	if len(sa) != 1 {
		t.Fatalf("shared 资产应保留")
	}
	if slices.Contains(sa[0].TaskIDs, taskA) || !slices.Contains(sa[0].TaskIDs, taskB) {
		t.Fatalf("shared task_ids 应解除 A 保留 B,得 %v", sa[0].TaskIDs)
	}
}

func TestQueryByTask(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	const taskID = int64(99999)
	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "taskquery.net", TaskID: taskID})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	assets, err := av2.QueryByTask(taskID, "", 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range assets {
		if a.ID == id {
			found = true
		}
	}
	if !found {
		t.Error("QueryByTask: inserted asset not found")
	}

	n, err := av2.CountByTask(taskID, "")
	if err != nil {
		t.Fatal(err)
	}
	if n < 1 {
		t.Errorf("CountByTask: got %d, want >= 1", n)
	}
	if counts, err := av2.CountsByTypeForTask(taskID); err != nil {
		t.Fatal(err)
	} else if counts["root_domain"] < 1 {
		t.Errorf("CountsByTypeForTask: root_domain = %d, want >= 1", counts["root_domain"])
	}

	// offset past the end must return nothing, not fall back to page 1
	rest, err := av2.QueryByTask(taskID, "", 10, n)
	if err != nil {
		t.Fatal(err)
	}
	if len(rest) != 0 {
		t.Errorf("QueryByTask offset=%d: got %d rows, want 0", n, len(rest))
	}
}

// 任务资产列表按页取,不再被固定条数截断:60 条资产用 25/页要能完整翻出来。
func TestQueryByTaskPaging(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	const taskID = int64(99998)
	const n = 60
	for i := 0; i < n; i++ {
		id, err := av2.UpsertRootDomain(UpsertRootDomainReq{
			Domain: fmt.Sprintf("paging-%02d.querybytask.test", i),
			TaskID: taskID,
		})
		if err != nil {
			t.Fatal(err)
		}
		defer deleteAsset(d, id)
	}

	total, err := av2.CountByTask(taskID, "root_domain")
	if err != nil {
		t.Fatal(err)
	}
	if total != n {
		t.Fatalf("CountByTask: got %d, want %d", total, n)
	}

	const size = 25
	seen := map[int64]bool{}
	for offset := 0; offset < total; offset += size {
		page, err := av2.QueryByTask(taskID, "root_domain", size, offset)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range page {
			if seen[a.ID] {
				t.Errorf("offset=%d: asset %d returned twice", offset, a.ID)
			}
			seen[a.ID] = true
		}
	}
	if len(seen) != n {
		t.Errorf("paged through %d assets, want %d", len(seen), n)
	}
}

func TestQueryByCompany(t *testing.T) {
	d, av2, cs := testSetup(t)
	defer d.Close()

	companyID, _, err := cs.UpsertCompany("QueryByCompanyCorp", "")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanupCompany(d, companyID)

	cs.AddScope(companyID, []string{"qbc-test.io"}, "test")

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "qbc-test.io"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	if err := cs.RecomputeAttribution(); err != nil {
		t.Fatal(err)
	}

	assets, err := av2.QueryByCompany(companyID, "root_domain", 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range assets {
		if a.ID == id {
			found = true
		}
	}
	if !found {
		t.Error("QueryByCompany: attributed asset not found")
	}

	n, err := av2.CountByCompany(companyID, "root_domain")
	if err != nil {
		t.Fatal(err)
	}
	if n < 1 {
		t.Errorf("CountByCompany: got %d, want >= 1", n)
	}

	// offset past the end must return nothing, not fall back to page 1
	rest, err := av2.QueryByCompany(companyID, "root_domain", 10, n)
	if err != nil {
		t.Fatal(err)
	}
	if len(rest) != 0 {
		t.Errorf("QueryByCompany offset=%d: got %d rows, want 0", n, len(rest))
	}
}

// 企业资产列表同样按页取,不被固定条数截断。
func TestQueryByCompanyPaging(t *testing.T) {
	d, av2, cs := testSetup(t)
	defer d.Close()

	companyID, _, err := cs.UpsertCompany("QueryByCompanyPagingCorp", "")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanupCompany(d, companyID)

	if added, _, _, errs := cs.AddScope(companyID, []string{"qbc-paging.io"}, "test"); added != 1 {
		t.Fatalf("AddScope: added=%d, errors=%v", added, errs)
	}

	// UpsertSubdomain 会顺带建根域名资产,一并清掉
	defer d.Exec(`DELETE FROM assets WHERE root_domain = 'qbc-paging.io'`)

	const n = 60
	for i := 0; i < n; i++ {
		if _, err := av2.UpsertSubdomain(UpsertSubdomainReq{
			Domain: fmt.Sprintf("paging-%02d.qbc-paging.io", i),
		}); err != nil {
			t.Fatal(err)
		}
	}

	total, err := av2.CountByCompany(companyID, "subdomain")
	if err != nil {
		t.Fatal(err)
	}
	if total != n {
		t.Fatalf("CountByCompany: got %d, want %d", total, n)
	}

	const size = 25
	seen := map[int64]bool{}
	for offset := 0; offset < total; offset += size {
		page, err := av2.QueryByCompany(companyID, "subdomain", size, offset)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range page {
			if seen[a.ID] {
				t.Errorf("offset=%d: asset %d returned twice", offset, a.ID)
			}
			seen[a.ID] = true
		}
	}
	if len(seen) != n {
		t.Errorf("paged through %d assets, want %d", len(seen), n)
	}
}

func TestCountsByType(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "counttest.example.biz"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	counts, err := av2.CountsByType()
	if err != nil {
		t.Fatal(err)
	}
	if counts["root_domain"] == 0 {
		t.Error("CountsByType: root_domain count should be > 0")
	}
}

// =====================================================================
// Company attribution at insert time
// =====================================================================

func TestCompanyAttributionAtInsertTime(t *testing.T) {
	d, av2, cs := testSetup(t)
	defer d.Close()

	companyID, _, err := cs.UpsertCompany("InsertAttrCorp", "")
	if err != nil {
		t.Fatal(err)
	}
	defer cleanupCompany(d, companyID)

	cs.AddScope(companyID, []string{"insertattr.com"}, "test")

	// Now insert a root domain — should be auto-attributed
	assetID, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "insertattr.com"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, assetID)

	var cid *int64
	d.QueryRow(`SELECT company_id FROM assets WHERE id = ?1`, assetID).Scan(&cid)
	if cid == nil || *cid != companyID {
		t.Errorf("attribution at insert time: want company %d, got %v", companyID, cid)
	}
}

// =====================================================================
// calcCSegment
// =====================================================================

func TestCalcCSegment(t *testing.T) {
	tests := []struct {
		ip   string
		want string
	}{
		{"192.168.1.5", "192.168.1.0/24"},
		{"10.0.0.255", "10.0.0.0/24"},
		{"", ""},
		{"notanip", ""},
	}
	for _, tc := range tests {
		got := calcCSegment(tc.ip)
		if got != tc.want {
			t.Errorf("calcCSegment(%q): want %q, got %q", tc.ip, tc.want, got)
		}
	}
}

// =====================================================================
// marshalStringArray
// =====================================================================

func TestMarshalStringArray(t *testing.T) {
	got := marshalStringArray([]string{"a", "b", "c"})
	if got != `["a","b","c"]` {
		t.Errorf("unexpected: %q", got)
	}
	got2 := marshalStringArray(nil)
	if got2 != "[]" {
		t.Errorf("empty: %q", got2)
	}
}

// =====================================================================
// normalizeURL
// =====================================================================

func TestNormalizeURL(t *testing.T) {
	tests := []struct {
		raw  string
		want string
	}{
		{"HTTPS://Example.COM/path", "https://example.com/path"},
		{"http://example.com/", "http://example.com"},
		{"http://example.com/page", "http://example.com/page"},
	}
	for _, tc := range tests {
		got := normalizeURL(tc.raw)
		if got != tc.want {
			t.Errorf("normalizeURL(%q): want %q, got %q", tc.raw, tc.want, got)
		}
	}
}

func TestAssetPaginationUsesStableIDTieBreaker(t *testing.T) {
	d, assets, _ := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	taskID := stamp
	marker := fmt.Sprintf("stable-page-%d", stamp)
	sharedSeen := time.Date(2026, time.August, 21, 9, 0, 0, 0, time.UTC)
	ids := make([]int64, 0, 5)
	for i := 0; i < 5; i++ {
		var id int64
		domain := fmt.Sprintf("%s-%d.invalid", marker, i)
		if err := d.QueryRow(`INSERT INTO assets(type,domain,root_domain,task_ids,last_seen)
			VALUES ('root_domain',?1,?1,json_array(?2),?3) RETURNING id`,
			domain, taskID, sharedSeen).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	defer func() {
		_, _ = d.Exec(`DELETE FROM assets WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?1))`, ids)
	}()

	want := slices.Clone(ids)
	slices.Reverse(want)
	collect := func(query func(limit, offset int) ([]*Asset, error)) []int64 {
		t.Helper()
		var got []int64
		for offset := 0; offset < len(ids); offset += 2 {
			page, err := query(2, offset)
			if err != nil {
				t.Fatal(err)
			}
			for _, asset := range page {
				got = append(got, asset.ID)
			}
		}
		return got
	}
	if got := collect(func(limit, offset int) ([]*Asset, error) {
		return assets.QueryByTask(taskID, "root_domain", limit, offset)
	}); !slices.Equal(got, want) {
		t.Fatalf("task pagination order=%v want=%v", got, want)
	}
	if got := collect(func(limit, offset int) ([]*Asset, error) {
		return assets.QueryDSL(marker, "root_domain", 0, limit, offset)
	}); !slices.Equal(got, want) {
		t.Fatalf("DSL pagination order=%v want=%v", got, want)
	}
}

// TestAssetIPRejectsHostname pins the write-side guard added after a hostname in
// assets.ip broke company attribution: every asset type that persists an ip must
// refuse a non-address, and the message must tell the caller how to fix it.
func TestAssetIPRejectsHostname(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	hostname := "d63cd476.cdn.ucloud.com.cn"
	cases := []struct {
		name string
		call func() (int64, error)
	}{
		{"ip", func() (int64, error) {
			return av2.UpsertIP(UpsertIPReq{IP: hostname})
		}},
		{"http service", func() (int64, error) {
			return av2.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://example.com/", IP: hostname})
		}},
		{"other service", func() (int64, error) {
			return av2.UpsertOtherService(UpsertOtherServiceReq{IP: hostname, Port: 22, ServiceName: "ssh"})
		}},
		{"endpoint", func() (int64, error) {
			return av2.UpsertEndpoint(UpsertEndpointReq{URL: "https://example.com/a", Method: "GET", IP: hostname})
		}},
	}
	for _, tc := range cases {
		id, err := tc.call()
		if !errors.Is(err, ErrAssetIPInvalid) {
			deleteAsset(d, id)
			t.Fatalf("%s: err=%v, want %v", tc.name, err, ErrAssetIPInvalid)
		}
		// The caller has to learn the remedy, not just that something was wrong.
		if !strings.Contains(err.Error(), hostname) || !strings.Contains(err.Error(), "type=subdomain") {
			t.Fatalf("%s: message is not actionable: %v", tc.name, err)
		}
	}

	// An empty ip stays legal for the types where it is optional, and a real
	// address is still accepted.
	id, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://ip-guard.example.com/"})
	if err != nil {
		t.Fatalf("empty ip rejected: %v", err)
	}
	deleteAsset(d, id)
	id, err = av2.UpsertIP(UpsertIPReq{IP: "203.0.113.7"})
	if err != nil {
		t.Fatalf("valid ip rejected: %v", err)
	}
	deleteAsset(d, id)
}

// TestQueryDSLInScopeMembership verifies that scope matching alone cannot import
// unrelated assets, and that the live opt-in switch applies to DSL and ID reads.
func TestQueryDSLInScopeMembership(t *testing.T) {
	d, assets, companies := testSetup(t)
	t.Cleanup(func() { _ = d.Close() })
	// Older asset fixtures tag synthetic task IDs 1/2; use a task with no existing membership.
	task, err := d.CreateTask("isolated task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	source, err := d.CreateTaskWithOptions("source", "goal", TaskCreateOptions{ShareGlobalAssets: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, candidate := range []*Task{task, source} {
		for {
			var count int
			if err := d.QueryRow(`SELECT count(*) FROM assets WHERE EXISTS (SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)`, candidate.ID).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if count == 0 {
				break
			}
			shared := candidate.ShareGlobalAssets
			_ = d.DeleteTask(candidate.ID)
			replacement, err := d.CreateTaskWithOptions("clean membership", "goal", TaskCreateOptions{ShareGlobalAssets: shared})
			if err != nil {
				t.Fatal(err)
			}
			*candidate = *replacement
		}
	}
	if !source.ShareGlobalAssets || task.ShareGlobalAssets {
		t.Fatal("incorrect creation defaults")
	}
	if _, err = d.Exec(`INSERT INTO task_relations(task_id,source_task_id) VALUES (?1,?2)`, task.ID, source.ID); err != nil {
		t.Fatal(err)
	}
	root := fmt.Sprintf("sharing-%d.invalid", time.Now().UnixNano())
	companyID, _, err := companies.UpsertCompany(root, "")
	if err != nil {
		t.Fatal(err)
	}
	var ids []int64
	insert := func(typ, domain, url string, owner int64) int64 {
		t.Helper()
		var id int64
		err := d.QueryRow(`INSERT INTO assets(type,domain,root_domain,url,ip,company_id,task_ids,last_seen)
   VALUES(?1,?2,?3,NULLIF(?4,''),'198.51.100.9',?5,json_array(?6),datetime('now','+0 seconds')) RETURNING id`, typ, domain, root, url, companyID, owner).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
		return id
	}
	own := insert("subdomain", "www."+root, "", task.ID)
	inherited := insert("service", "www."+root, "http://www."+root+":8080/", source.ID)
	foreign := insert("service", "www."+root, "http://www."+root+":9090/", 0)
	connector := insert("root_domain", root, "", 0)
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_ = d.DeleteTask(source.ID)
		_, _ = assets.DeleteByIDs(ids)
		_, _ = d.Exec(`DELETE FROM companies WHERE id=?1`, companyID)
	})
	if err := assets.upsertTaskScope(TaskScope{TaskID: task.ID, Kind: "root_domain", Domain: root}); err != nil {
		t.Fatal(err)
	}
	assertIDs := func(got []*Asset, err error, want ...int64) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		seen := map[int64]bool{}
		for _, a := range got {
			seen[a.ID] = true
		}
		if len(seen) != len(want) {
			t.Fatalf("got ids %v want %v", seen, want)
		}
		for _, id := range want {
			if !seen[id] {
				t.Fatalf("missing %d from %v", id, seen)
			}
		}
	}
	query := fmt.Sprintf("id==%d OR id==%d OR id==%d OR id==%d", foreign, own, inherited, connector)
	got, err := assets.QueryDSLInScope(query, "", task.ID, 50, 0)
	assertIDs(got, err, own, inherited)
	got, err = assets.GetByIDsInScope(task.ID, ids)
	assertIDs(got, err, own, inherited)
	got, err = assets.QueryDSL(query, "subdomain", task.ID, 50, 0)
	assertIDs(got, err, own)
	count, err := assets.CountDSL(query, "subdomain", task.ID)
	if err != nil || count != 1 {
		t.Fatalf("OR bypassed count filters: %d %v", count, err)
	}
	// A source's opt-in never grants this task global reads.
	cov, err := assets.TaskCoverageWithSources(task.ID)
	if err != nil || cov.Denominator != 2 {
		t.Fatalf("coverage leak: %+v %v", cov, err)
	}
	legacy, err := assets.TaskCoverage(task.ID, task.ExplorationID)
	if err != nil || legacy.Denominator != 2 {
		t.Fatalf("legacy coverage leak: %+v %v", legacy, err)
	}
	graph, err := assets.BuildCoverageGraph(task.ID, task.ExplorationID)
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range graph.Nodes {
		if n.AssetID == foreign || n.AssetID == connector {
			t.Fatalf("foreign graph asset: %+v", n)
		}
	}
	cos, err := companies.ListCompaniesForTask(task.ID)
	if err != nil || len(cos) != 1 || cos[0].AssetCount != 2 {
		t.Fatalf("company isolation: %+v %v", cos, err)
	}
	for _, enabled := range []bool{true, false} {
		updated, err := d.UpdateTask(task.ID, TaskPatch{ShareGlobalAssets: &enabled})
		if err != nil || updated.ShareGlobalAssets != enabled {
			t.Fatalf("update: %+v %v", updated, err)
		}
		saved, err := d.GetTask(task.ID)
		if err != nil || saved.ShareGlobalAssets != enabled {
			t.Fatalf("reload: %+v %v", saved, err)
		}
		want := []int64{own, inherited}
		if enabled {
			want = ids
		}
		got, err = assets.QueryDSLInScope(query, "", task.ID, 50, 0)
		assertIDs(got, err, want...)
		got, err = assets.GetByIDsInScope(task.ID, ids)
		assertIDs(got, err, want...)
	}
	got, err = assets.QueryDSLInScope(query, "", 0, 50, 0)
	assertIDs(got, err, ids...)
	empty, err := d.CreateTask("empty task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(empty.ID)
	got, err = assets.QueryDSLInScope(query, "", empty.ID, 50, 0)
	assertIDs(got, err)
	// Explicit company selection imports a snapshot even with global sharing off.
	associated, err := d.CreateTaskWithOptions("company task", "goal", TaskCreateOptions{CompanyIDs: []int64{companyID}})
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(associated.ID)
	got, err = assets.GetByIDsInScope(associated.ID, ids)
	assertIDs(got, err, ids...)
}

// =====================================================================
// extra JSON merge (json_merge_objects)
// =====================================================================

// TestUpsertExtraMergeStaysValidJSON reproduces the legacy defect: the DO UPDATE
// clause merged extra with `||` (text concatenation), so any re-upsert of a row
// that already carried a JSON object in extra produced invalid JSON like
// '{"a":1}{}'. After the fix the merge is a real object merge and repeated
// upserts keep extra a valid JSON object.
func TestUpsertExtraMergeStaysValidJSON(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "extramerge.io", TaskID: 1})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	// Simulate an earlier writer that populated extra (Task 3 adds the column
	// to the Req; until then only raw SQL can put an object there).
	if _, err := d.Exec(`UPDATE assets SET extra = ?1 WHERE id = ?2`, `{"fofa_q":"x"}`, id); err != nil {
		t.Fatal(err)
	}

	// Re-upsert the same domain — the legacy code corrupted extra here.
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "extramerge.io", TaskID: 2}); err != nil {
		t.Fatal(err)
	}

	var extraRaw []byte
	if err := d.QueryRow(`SELECT extra FROM assets WHERE id = ?1`, id).Scan(&extraRaw); err != nil {
		t.Fatal(err)
	}
	var extra map[string]any
	if err := json.Unmarshal(extraRaw, &extra); err != nil {
		t.Fatalf("extra is not valid JSON after re-upsert: %v (raw=%s)", err, string(extraRaw))
	}
	if extra["fofa_q"] != "x" {
		t.Fatalf("expected existing extra key preserved, got %s", string(extraRaw))
	}
}

// TestUpsertSubdomainExtraMergeStaysValidJSON covers the same legacy defect on
// the subdomain upsert path.
func TestUpsertSubdomainExtraMergeStaysValidJSON(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "sub.extramerge.io", TaskID: 1})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	if _, err := d.Exec(`UPDATE assets SET extra = ?1 WHERE id = ?2`, `{"quake_ts":"y"}`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "sub.extramerge.io", TaskID: 2}); err != nil {
		t.Fatal(err)
	}

	var extraRaw []byte
	if err := d.QueryRow(`SELECT extra FROM assets WHERE id = ?1`, id).Scan(&extraRaw); err != nil {
		t.Fatal(err)
	}
	var extra map[string]any
	if err := json.Unmarshal(extraRaw, &extra); err != nil {
		t.Fatalf("extra is not valid JSON after re-upsert: %v (raw=%s)", err, string(extraRaw))
	}
	if extra["quake_ts"] != "y" {
		t.Fatalf("expected existing extra key preserved, got %s", string(extraRaw))
	}
}

// TestJSONMergeObjectsFn exercises the registered scalar function directly.
func TestJSONMergeObjectsFn(t *testing.T) {
	d, _, _ := testSetup(t)
	defer d.Close()

	var got string
	if err := d.QueryRow(`SELECT json_merge_objects('{"a":1,"b":2}','{"b":3,"c":4}')`).Scan(&got); err != nil {
		t.Fatalf("json_merge_objects not available: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(got), &m); err != nil {
		t.Fatalf("merge result invalid JSON: %v (raw=%s)", err, got)
	}
	if m["a"] != float64(1) || m["b"] != float64(3) || m["c"] != float64(4) {
		t.Fatalf("shallow merge wrong: %s", got)
	}

	// NULL / non-object sides fall back to the other side.
	var single string
	if err := d.QueryRow(`SELECT json_merge_objects(NULL,'{"k":1}')`).Scan(&single); err != nil {
		t.Fatal(err)
	}
	if single != `{"k":1}` {
		t.Fatalf("NULL fallback wrong: %s", single)
	}
	var empty string
	if err := d.QueryRow(`SELECT json_merge_objects('not json','{"k":2}')`).Scan(&empty); err != nil {
		t.Fatal(err)
	}
	if empty != `{"k":2}` {
		t.Fatalf("invalid-JSON fallback wrong: %s", empty)
	}
	var bothBad string
	if err := d.QueryRow(`SELECT json_merge_objects('not json',NULL)`).Scan(&bothBad); err != nil {
		t.Fatal(err)
	}
	if bothBad != `{}` {
		t.Fatalf("both-invalid fallback wrong: %s", bothBad)
	}
}

// =====================================================================
// Task 2: import/enrichment columns migration + Asset struct fields
// =====================================================================

var assetImportNewColumns = []string{
	"os", "country", "city", "asn", "org", "banner",
	"note", "tags", "importance", "asset_status",
	"source_type", "source_detail", "batch_id", "created_by_batch",
}

func TestAssetImportColumnsMigrated(t *testing.T) {
	d, _, _ := testSetup(t)
	defer d.Close()

	for _, col := range assetImportNewColumns {
		var n int
		if err := d.QueryRow(`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("assets.%s missing after migration", col)
		}
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM pragma_table_info('asset_import_batches')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n == 0 {
		t.Fatal("asset_import_batches table missing after migration")
	}
}

func TestAssetRoundtripNewFields(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "roundtrip.io", TaskID: 1})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	_, err = d.Exec(`UPDATE assets SET
		os=?1, country=?2, city=?3, asn=?4, org=?5, banner=?6,
		note=?7, tags=?8, importance=?9, asset_status=?10,
		source_type=?11, source_detail=?12, batch_id=?13, created_by_batch=?14
		WHERE id=?15`,
		"Linux", "中国", "杭州", "AS4134", "CHINANET", "nginx banner",
		"边界资产", `["tag1","tag2"]`, "high", "alive",
		"engine", `{"engine":"fofa","query":"domain=\"roundtrip.io\""}`, "imp_x1", "imp_x1", id)
	if err != nil {
		t.Fatal(err)
	}

	got, err := av2.GetByIDs([]int64{id})
	if err != nil || len(got) != 1 {
		t.Fatalf("GetByIDs failed: %v (%d)", err, len(got))
	}
	a := got[0]
	if a.OS == nil || *a.OS != "Linux" {
		t.Errorf("os: %v", a.OS)
	}
	if a.Country != "中国" || a.City != "杭州" {
		t.Errorf("geo: %q/%q", a.Country, a.City)
	}
	if a.ASN != "AS4134" || a.Org != "CHINANET" {
		t.Errorf("asn/org: %q/%q", a.ASN, a.Org)
	}
	if a.Banner == nil || *a.Banner != "nginx banner" {
		t.Errorf("banner: %v", a.Banner)
	}
	if a.Note != "边界资产" || a.Importance != "high" || a.AssetStatus != "alive" {
		t.Errorf("annotation: %q/%q/%q", a.Note, a.Importance, a.AssetStatus)
	}
	if len(a.Tags) != 2 || a.Tags[0] != "tag1" || a.Tags[1] != "tag2" {
		t.Errorf("tags: %v", a.Tags)
	}
	if a.SourceType != "engine" || a.BatchID != "imp_x1" || a.CreatedByBatch != "imp_x1" {
		t.Errorf("source: %q/%q/%q", a.SourceType, a.BatchID, a.CreatedByBatch)
	}
	if a.SourceDetail["engine"] != "fofa" {
		t.Errorf("source_detail: %v", a.SourceDetail)
	}
}

// =====================================================================
// Task 3: upsert engine-field semantics
// =====================================================================

// TestUpsertSubdomainEngineFields covers: full-field write (①), partial
// re-upsert keeps existing enrichment and created_by_batch while batch_id
// follows the last toucher (②), and empty-field re-upsert preserves source
// provenance (③).
func TestUpsertSubdomainEngineFields(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertSubdomain(UpsertSubdomainReq{
		Domain:      "eng.example.io",
		RecordType:  "A",
		RecordValue: []string{"203.0.113.9"},
		OS:          "Linux",
		Country:     "中国",
		City:        "北京",
		ASN:         "AS9808",
		Org:         "CMNET",
		Extra:       map[string]any{"cert_issuer": "Let's Encrypt"},
		SourceType:  "engine",
		SourceDetail: map[string]any{
			"engine": "fofa",
			"query":  `domain="example.io"`,
		},
		BatchKey: "b1",
		TaskID:   0,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)
	// also clean the side-effect ip/root_domain rows
	defer d.Exec(`DELETE FROM assets WHERE root_domain='example.io' OR ip='203.0.113.9'`)

	read := func() *Asset {
		got, err := av2.GetByIDs([]int64{id})
		if err != nil || len(got) != 1 {
			t.Fatalf("read failed: %v", err)
		}
		return got[0]
	}
	a := read()
	if a.OS == nil || *a.OS != "Linux" || a.Country != "中国" || a.City != "北京" ||
		a.ASN != "AS9808" || a.Org != "CMNET" {
		t.Fatalf("full-field write wrong: %+v geo/os", a)
	}
	if a.SourceType != "engine" || a.BatchID != "b1" || a.CreatedByBatch != "b1" {
		t.Fatalf("source write wrong: %q/%q/%q", a.SourceType, a.BatchID, a.CreatedByBatch)
	}
	if a.SourceDetail["engine"] != "fofa" {
		t.Fatalf("source_detail wrong: %v", a.SourceDetail)
	}
	if a.Extra["cert_issuer"] != "Let's Encrypt" {
		t.Fatalf("extra wrong: %v", a.Extra)
	}

	// ② re-upsert (same dedup key: domain+record_type) with only BatchKey=b2:
	// enrichment/source preserved, batch_id follows, created_by_batch stays b1.
	if _, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "eng.example.io", RecordType: "A", BatchKey: "b2"}); err != nil {
		t.Fatal(err)
	}
	a = read()
	if a.OS == nil || *a.OS != "Linux" || a.Country != "中国" || a.ASN != "AS9808" {
		t.Fatalf("re-upsert must keep enrichment: %+v", a)
	}
	if a.SourceType != "engine" || a.SourceDetail["engine"] != "fofa" {
		t.Fatalf("re-upsert must keep source: %q %v", a.SourceType, a.SourceDetail)
	}
	if a.BatchID != "b2" {
		t.Fatalf("batch_id should follow last toucher: %q", a.BatchID)
	}
	if a.CreatedByBatch != "b1" {
		t.Fatalf("created_by_batch must stay: %q", a.CreatedByBatch)
	}

	// ③ re-upsert (same key) passing no new fields at all: source untouched.
	if _, err := av2.UpsertSubdomain(UpsertSubdomainReq{Domain: "eng.example.io", RecordType: "A", TaskID: 3}); err != nil {
		t.Fatal(err)
	}
	a = read()
	if a.SourceType != "engine" || a.BatchID != "b2" || a.CreatedByBatch != "b1" {
		t.Fatalf("empty re-upsert must preserve source columns: %q/%q/%q", a.SourceType, a.BatchID, a.CreatedByBatch)
	}
}

// TestUpsertBannerSemantics: banner is a latest-probe fact like status_code —
// a non-null new value overwrites, an empty new value keeps the old one.
func TestUpsertBannerSemantics(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		Domain: "svc.example.io", IP: "203.0.113.20", Port: 6379,
		ServiceName: "redis", Banner: "REDIS-7.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = av2.DeleteByHost("svc.example.io")
		_, _ = av2.DeleteByHost("203.0.113.20")
	}()

	read := func() string {
		got, err := av2.GetByIDs([]int64{id})
		if err != nil || len(got) != 1 {
			t.Fatalf("read failed: %v", err)
		}
		if got[0].Banner == nil {
			return ""
		}
		return *got[0].Banner
	}
	if v := read(); v != "REDIS-7.0" {
		t.Fatalf("banner write wrong: %q", v)
	}

	// non-null overwrites
	if _, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		Domain: "svc.example.io", IP: "203.0.113.20", Port: 6379,
		ServiceName: "redis", Banner: "REDIS-7.2",
	}); err != nil {
		t.Fatal(err)
	}
	if v := read(); v != "REDIS-7.2" {
		t.Fatalf("non-null banner must overwrite: %q", v)
	}

	// empty keeps
	if _, err := av2.UpsertOtherService(UpsertOtherServiceReq{
		Domain: "svc.example.io", IP: "203.0.113.20", Port: 6379,
		ServiceName: "redis",
	}); err != nil {
		t.Fatal(err)
	}
	if v := read(); v != "REDIS-7.2" {
		t.Fatalf("empty banner must keep old: %q", v)
	}
}

// TestUpsertSideEffectBatchPropagation: rows created by the upsert pipeline's
// internal side effects (subdomain→ip, service→root_domain/subdomain/ip) carry
// the same batch/source values so batch rollback can see them.
func TestUpsertSideEffectBatchPropagation(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	if _, err := av2.UpsertSubdomain(UpsertSubdomainReq{
		Domain:      "sidefx.example.io",
		RecordType:  "A",
		RecordValue: []string{"203.0.113.30"},
		BatchKey:    "bfx",
		SourceType:  "engine",
	}); err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE root_domain='example.io' OR ip='203.0.113.30'`)

	var subBatch, ipBatch, rootBatch string
	if err := d.QueryRow(`SELECT created_by_batch FROM assets WHERE domain='sidefx.example.io' AND type='subdomain'`).Scan(&subBatch); err != nil {
		t.Fatal(err)
	}
	if err := d.QueryRow(`SELECT COALESCE(created_by_batch,'') FROM assets WHERE ip='203.0.113.30' AND type='ip'`).Scan(&ipBatch); err != nil {
		t.Fatal(err)
	}
	if err := d.QueryRow(`SELECT COALESCE(created_by_batch,'') FROM assets WHERE domain='example.io' AND type='root_domain'`).Scan(&rootBatch); err != nil {
		t.Fatal(err)
	}
	if subBatch != "bfx" || ipBatch != "bfx" || rootBatch != "bfx" {
		t.Fatalf("side-effect rows missing batch stamp: sub=%q ip=%q root=%q", subBatch, ipBatch, rootBatch)
	}

	// service path: linkHostAssets should stamp too
	if _, err := av2.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://web2.example.io", BatchKey: "bsvc", SourceType: "engine",
	}); err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM assets WHERE root_domain='example.io' AND created_by_batch IN ('bsvc')`)
	var svcSubBatch string
	if err := d.QueryRow(`SELECT COALESCE(created_by_batch,'') FROM assets WHERE domain='web2.example.io' AND type='subdomain'`).Scan(&svcSubBatch); err != nil {
		t.Fatal(err)
	}
	if svcSubBatch != "bsvc" {
		t.Fatalf("service side-effect subdomain missing batch stamp: %q", svcSubBatch)
	}
}

// TestUpsertExtraMergeViaReq: Extra maps from two upserts merge object-wise.
func TestUpsertExtraMergeViaReq(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{
		Domain: "xmerge.io", Extra: map[string]any{"fofa_q": "x"},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{
		Domain: "xmerge.io", Extra: map[string]any{"quake_ts": "y"},
	}); err != nil {
		t.Fatal(err)
	}
	got, err := av2.GetByIDs([]int64{id})
	if err != nil || len(got) != 1 {
		t.Fatalf("read failed: %v", err)
	}
	if got[0].Extra["fofa_q"] != "x" || got[0].Extra["quake_ts"] != "y" {
		t.Fatalf("extra merge wrong: %v", got[0].Extra)
	}
}

// =====================================================================
// Task 4: annotation PATCH + import batches + guarded rollback
// =====================================================================

func TestUpdateAssetAnnotation(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	id, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "annot.io"})
	if err != nil {
		t.Fatal(err)
	}
	defer deleteAsset(d, id)

	// full update
	err = av2.UpdateAssetAnnotation(id, AssetAnnotation{
		Note:        &[]string{"边界资产"}[0],
		Tags:        []string{"web", "edge"},
		Importance:  &[]string{"high"}[0],
		AssetStatus: &[]string{"alive"}[0],
	})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := av2.GetByIDs([]int64{id})
	a := got[0]
	if a.Note != "边界资产" || a.Importance != "high" || a.AssetStatus != "alive" {
		t.Fatalf("annotation write wrong: %q/%q/%q", a.Note, a.Importance, a.AssetStatus)
	}
	if len(a.Tags) != 2 || a.Tags[0] != "web" {
		t.Fatalf("tags wrong: %v", a.Tags)
	}

	// nil fields preserved
	err = av2.UpdateAssetAnnotation(id, AssetAnnotation{
		Note: &[]string{"改备注"}[0],
	})
	if err != nil {
		t.Fatal(err)
	}
	got, _ = av2.GetByIDs([]int64{id})
	a = got[0]
	if a.Note != "改备注" || a.Importance != "high" || len(a.Tags) != 2 {
		t.Fatalf("nil fields must preserve: %q/%q/%v", a.Note, a.Importance, a.Tags)
	}

	// invalid enum values rejected
	if err := av2.UpdateAssetAnnotation(id, AssetAnnotation{Importance: &[]string{"urgent"}[0]}); err == nil {
		t.Fatal("invalid importance must be rejected")
	}
	if err := av2.UpdateAssetAnnotation(id, AssetAnnotation{AssetStatus: &[]string{"zombie"}[0]}); err == nil {
		t.Fatal("invalid asset_status must be rejected")
	}
	// nil enums preserved, valid empties (clear) accepted
	if err := av2.UpdateAssetAnnotation(id, AssetAnnotation{Importance: &[]string{""}[0], AssetStatus: &[]string{"offline"}[0]}); err != nil {
		t.Fatalf("clear importance / set status must pass: %v", err)
	}
}

func TestRollbackImportBatchGuardMatrix(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	// batch b1 creates three root domains
	for _, dom := range []string{"rb-clean.io", "rb-tasked.io", "rb-annotated.io"} {
		if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: dom, BatchKey: "b1", SourceType: "engine"}); err != nil {
			t.Fatal(err)
		}
	}
	// rb-later.io created by b1 then touched by batch b2 (batch_id != created_by_batch)
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "rb-later.io", BatchKey: "b1", SourceType: "engine"}); err != nil {
		t.Fatal(err)
	}
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "rb-later.io", BatchKey: "b2", SourceType: "engine"}); err != nil {
		t.Fatal(err)
	}

	// task claims rb-tasked.io
	taskID, err := d.CreateTask("rb guard", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(taskID.ID)
	got, _ := av2.GetByIDs(nil)
	_ = got
	var taskedID int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE domain='rb-tasked.io'`).Scan(&taskedID); err != nil {
		t.Fatal(err)
	}
	if _, err := av2.UpsertRootDomain(UpsertRootDomainReq{Domain: "rb-tasked.io", TaskID: taskID.ID}); err != nil {
		t.Fatal(err)
	}

	// annotate rb-annotated.io
	var annID int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE domain='rb-annotated.io'`).Scan(&annID); err != nil {
		t.Fatal(err)
	}
	if err := av2.UpdateAssetAnnotation(annID, AssetAnnotation{Note: &[]string{"keep me"}[0]}); err != nil {
		t.Fatal(err)
	}

	deleted, skipped, err := av2.RollbackImportBatch("b1")
	if err != nil {
		t.Fatal(err)
	}
	// clean: rb-clean.io; touched: rb-tasked (task), rb-annotated (note), rb-later (b2)
	if deleted != 1 || skipped != 3 {
		t.Fatalf("rollback matrix wrong: deleted=%d skipped=%d (want 1/3)", deleted, skipped)
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM assets WHERE domain='rb-clean.io'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("clean row should be deleted: %d %v", n, err)
	}
	for _, keep := range []string{"rb-tasked.io", "rb-annotated.io", "rb-later.io"} {
		if err := d.QueryRow(`SELECT count(*) FROM assets WHERE domain=?1`, keep).Scan(&n); err != nil || n != 1 {
			t.Fatalf("guarded row %s must survive: %d %v", keep, n, err)
		}
	}
	// cleanup
	_, _ = d.Exec(`DELETE FROM assets WHERE domain LIKE 'rb-%'`)
}

func TestListImportBatches(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()

	if _, err := av2.CreateImportBatch(ImportBatch{BatchKey: "lb-2", Name: "FOFA domain=test.io", SourceType: "engine", Engine: "fofa", Query: `domain="test.io"`}); err != nil {
		t.Fatal(err)
	}
	if _, err := av2.CreateImportBatch(ImportBatch{BatchKey: "lb-1", Name: "fofa-export.xlsx", SourceType: "file", FileName: "fofa-export.xlsx"}); err != nil {
		t.Fatal(err)
	}
	if err := av2.FinishImportBatch("lb-2", 10, 7, 2, 1); err != nil {
		t.Fatal(err)
	}
	defer d.Exec(`DELETE FROM asset_import_batches WHERE batch_key IN ('lb-1','lb-2')`)

	batches, err := av2.ListImportBatches(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(batches) < 2 {
		t.Fatalf("expected >=2 batches, got %d", len(batches))
	}
	// newest first
	if batches[0].BatchKey != "lb-1" {
		t.Fatalf("newest batch should be first: %+v", batches[0])
	}
	var lb2 *ImportBatch
	for _, b := range batches {
		if b.BatchKey == "lb-2" {
			lb2 = b
		}
	}
	if lb2 == nil || lb2.TotalFetched != 10 || lb2.Imported != 7 || lb2.Updated != 2 || lb2.Failed != 1 || lb2.Engine != "fofa" {
		t.Fatalf("batch stats wrong: %+v", lb2)
	}
}

// =====================================================================
// Task 5: DSL enrichment fields / dotted extra keys / array exact fix
// =====================================================================

func seedDSLEnrichAssets(t *testing.T, av2 *AssetStore, d *DB) map[string]int64 {
	t.Helper()
	ids := map[string]int64{}
	mk := func(dom string, typ string) int64 {
		var id int64
		var err error
		switch typ {
		case "root_domain":
			id, err = av2.UpsertRootDomain(UpsertRootDomainReq{Domain: dom})
		case "http":
			id, err = av2.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://" + dom, StatusCode: &[]int{200}[0]})
		case "other":
			id, err = av2.UpsertOtherService(UpsertOtherServiceReq{Domain: dom, Port: 6379, ServiceName: "redis"})
		}
		if err != nil {
			t.Fatal(err)
		}
		ids[dom] = id
		return id
	}
	mk("dsl-geo.io", "root_domain")
	mk("dsl-svc.io", "http")
	mk("dsl-other.io", "other")
	d.Exec(`UPDATE assets SET country='中国', city='杭州', asn='AS9808', org='CMNET', os='Linux' WHERE domain='dsl-geo.io'`)
	d.Exec(`UPDATE assets SET banner='nginx/1.24 server header' WHERE domain='dsl-svc.io' AND type='service' AND service_type='http'`)
	d.Exec(`UPDATE assets SET tags='["web","edge"]', note='边界', importance='high', asset_status='alive', source_type='engine', batch_id='bdsl', created_by_batch='bdsl' WHERE domain='dsl-other.io' AND type='service'`)
	d.Exec(`UPDATE assets SET extra='{"cert_issuer":"Let''s Encrypt"}' WHERE domain='dsl-svc.io' AND type='service' AND service_type='http'`)
	t.Cleanup(func() {
		d.Exec(`DELETE FROM assets WHERE domain LIKE 'dsl-%'`)
	})
	return ids
}

func TestDSLNewFields(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()
	ids := seedDSLEnrichAssets(t, av2, d)

	cases := []struct {
		name, dsl, wantDomain string
	}{
		{"country", `country="中国"`, "dsl-geo.io"},
		{"city", `city="杭州"`, "dsl-geo.io"},
		{"asn", `asn="AS9808"`, "dsl-geo.io"},
		{"org", `org="CMNET"`, "dsl-geo.io"},
		{"os", `os="Linux"`, "dsl-geo.io"},
		{"banner fuzzy", `banner="nginx"`, "dsl-svc.io"},
		{"tag exact", `tag=="web"`, "dsl-other.io"},
		{"tag fuzzy", `tag=web`, "dsl-other.io"},
		{"note", `note="边界"`, "dsl-other.io"},
		{"importance", `importance="high"`, "dsl-other.io"},
		{"asset_status", `asset_status="alive"`, "dsl-other.io"},
		{"source_type", `source_type="engine"`, "dsl-other.io"},
		{"batch", `batch="bdsl"`, "dsl-other.io"},
		{"extra dotted", `extra.cert_issuer="Let's Encrypt"`, "dsl-svc.io"},
		{"bare word hits banner", `nginx`, "dsl-svc.io"},
	}
	for _, c := range cases {
		got, err := av2.QueryDSL(c.dsl, "", 0, 50, 0)
		if err != nil {
			t.Fatalf("%s: query error: %v", c.name, err)
		}
		if len(got) != 1 || got[0].Domain != c.wantDomain {
			var gotDomains []string
			for _, g := range got {
				gotDomains = append(gotDomains, g.Domain)
			}
			t.Fatalf("%s: want [%s], got %v", c.name, c.wantDomain, gotDomains)
		}
		if ids[c.wantDomain] != got[0].ID {
			t.Fatalf("%s: id mismatch %d != %d", c.name, got[0].ID, ids[c.wantDomain])
		}
	}

	// tag negation: `tag!=web` excludes the TAGGED row (the dsl-other.io service
	// row) while untagged rows — including its own subdomain row — stay.
	got, err := av2.QueryDSL(`tag!=web`, "", 0, 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, g := range got {
		if g.ID == ids["dsl-other.io"] {
			t.Fatalf("tag!=web must exclude the tagged service row: %+v", got)
		}
	}
	if len(got) == 0 {
		t.Fatal("tag!=web returned nothing; expected the untagged rows")
	}
}

// TestDSLStatusAliasUnchanged pins that `status=200` still means status_code
// (numeric) — the new state column must not steal the alias.
func TestDSLStatusAliasUnchanged(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()
	ids := seedDSLEnrichAssets(t, av2, d)

	got, err := av2.QueryDSL(`status=200`, "service", 0, 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Domain != "dsl-svc.io" {
		t.Fatalf("status=200 must filter on status_code: %+v", got)
	}
	// asset_status is reachable under its own name
	got, err = av2.QueryDSL(`asset_status="alive"`, "", 0, 50, 0)
	if err != nil || len(got) != 1 || got[0].Domain != "dsl-other.io" {
		t.Fatalf("asset_status field broken: %v %+v", err, got)
	}
	_ = ids
}

// TestDSLArrayExactExecutesOnSQLite pins that array `==` compiles to SQL the
// real engine accepts (the legacy `= ANY(col)` form errors on SQLite).
func TestDSLArrayExactExecutesOnSQLite(t *testing.T) {
	d, av2, _ := testSetup(t)
	defer d.Close()
	seedDSLEnrichAssets(t, av2, d)

	if _, err := av2.QueryDSL(`tech=="x"`, "", 0, 50, 0); err != nil {
		t.Fatalf("array == must execute on SQLite: %v", err)
	}
	if _, err := av2.QueryDSL(`technology=="x"`, "", 0, 50, 0); err != nil {
		t.Fatalf("technology == must execute on SQLite: %v", err)
	}
	// a well-formed but unknown extra key executes and matches nothing
	got, err := av2.QueryDSL(`extra.nosuchkey="x"`, "", 0, 50, 0)
	if err != nil {
		t.Fatalf("unknown extra key must execute: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("unknown extra key must match nothing: %+v", got)
	}
}

// TestOpenOnOldSchemaAppliesImportMigration 复现终审 Critical#1:旧库(基线版本
// schema,无增强列)在启动迁移时,当前 schema.sql 若包含针对新列的条件索引,
// applySchema 阶段就会因 "no such column" 直接失败 —— 条件索引必须只活在
// ensureAssetImportColumns 里(与 ensureFindingQualityColumns 同一规则)。
func TestOpenOnOldSchemaAppliesImportMigration(t *testing.T) {
	oldSchema, err := os.ReadFile("testdata/old_schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(t.TempDir(), "old.db")
	raw, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(string(oldSchema)); err != nil {
		t.Fatalf("seed old schema: %v", err)
	}
	// 造一行旧库数据,验证迁移后数据存活
	if _, err := raw.Exec(`INSERT INTO assets(type, domain, task_ids) VALUES ('root_domain','legacy.io','[]')`); err != nil {
		t.Fatal(err)
	}
	raw.Close()

	// 以当前 db.Open 的同序迁移流程打开旧库
	dsn := dbPath + "?_pragma=busy_timeout(5000)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("Open on old-schema DB failed: %v", err)
	}
	defer d.Close()
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM assets WHERE domain='legacy.io'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("legacy row must survive migration: %d %v", n, err)
	}
	for _, col := range assetImportNewColumns {
		var c int
		if err := d.QueryRow(`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col).Scan(&c); err != nil || c != 1 {
			t.Fatalf("column %s missing after migration: %d %v", col, c, err)
		}
	}
	var idx int
	if err := d.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='index' AND name='idx_assets_country'`).Scan(&idx); err != nil || idx != 1 {
		t.Fatalf("conditional index missing after migration: %d %v", idx, err)
	}
}

// detailRowCount returns how many rows a detail table holds for one asset.
func detailRowCount(t *testing.T, d *DB, table string, assetID int64) int {
	t.Helper()
	var n int
	if err := d.QueryRow("SELECT count(*) FROM "+table+" WHERE asset_id = ?1", assetID).Scan(&n); err != nil {
		t.Fatalf("count %s for asset %d: %v", table, assetID, err)
	}
	return n
}

func assetDetailKind(t *testing.T, d *DB, assetID int64) string {
	t.Helper()
	var kind string
	if err := d.QueryRow(`SELECT detail_kind FROM assets WHERE id = ?1`, assetID).Scan(&kind); err != nil {
		t.Fatalf("detail_kind for asset %d: %v", assetID, err)
	}
	return kind
}

func TestUpsertWritesDetailAndProjection(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	rootID, err := store.UpsertRootDomain(UpsertRootDomainReq{Domain: "dual.example.test", ICP: "ICP-DUAL"})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	ipID, err := store.UpsertIP(UpsertIPReq{IP: "10.0.0.5", OS: "linux"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	subID, err := store.UpsertSubdomain(UpsertSubdomainReq{
		Domain: "www.dual.example.test", RecordType: "A", RecordValue: []string{"10.0.0.5"},
	})
	if err != nil {
		t.Fatalf("upsert subdomain: %v", err)
	}
	appID, err := store.UpsertApp(UpsertAppReq{
		Name: "DualApp", BundleID: "com.dual.app", Category: "portal",
	})
	if err != nil {
		t.Fatalf("upsert app: %v", err)
	}
	httpID, err := store.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: "https://web.dual.example.test/login", PageTitle: "Login",
	})
	if err != nil {
		t.Fatalf("upsert http service: %v", err)
	}
	sshID, err := store.UpsertOtherService(UpsertOtherServiceReq{
		IP: "10.0.0.5", Port: 22, ServiceName: "ssh",
	})
	if err != nil {
		t.Fatalf("upsert other service: %v", err)
	}
	epID, err := store.UpsertEndpoint(UpsertEndpointReq{
		URL: "https://api.dual.example.test/v1/users", Method: "POST",
	})
	if err != nil {
		t.Fatalf("upsert endpoint: %v", err)
	}

	want := []struct {
		name   string
		table  string
		id     int64
		kind   string
		column string
		value  string
	}{
		{"root", "asset_root_domains", rootID, "root_domain", "domain", "dual.example.test"},
		{"ip", "asset_ips", ipID, "ip", "ip", "10.0.0.5"},
		{"subdomain", "asset_subdomains", subID, "subdomain", "fqdn", "www.dual.example.test"},
		{"app", "asset_apps", appID, "app", "app_name", "DualApp"},
		{"http", "asset_web_pages", httpID, "web_page", "url", "https://web.dual.example.test/login"},
		{"ssh", "asset_services", sshID, "service", "service_name", "ssh"},
		{"endpoint", "asset_apis", epID, "api", "method", "POST"},
	}
	for _, tc := range want {
		if n := detailRowCount(t, d, tc.table, tc.id); n != 1 {
			t.Fatalf("%s detail rows = %d, want 1", tc.name, n)
		}
		if got := assetDetailKind(t, d, tc.id); got != tc.kind {
			t.Fatalf("%s detail_kind = %q, want %q", tc.name, got, tc.kind)
		}
		var got string
		if err := d.QueryRow("SELECT "+tc.column+" FROM "+tc.table+" WHERE asset_id = ?1", tc.id).Scan(&got); err != nil {
			t.Fatalf("%s detail %s: %v", tc.name, tc.column, err)
		}
		if got != tc.value {
			t.Fatalf("%s detail %s = %q, want %q", tc.name, tc.column, got, tc.value)
		}
	}

	// The HTTP service root owns a web_page detail plus an ensured network
	// service asset for the same host:port.
	var serviceCount int
	if err := d.QueryRow(`
SELECT count(*) FROM asset_services svc
JOIN assets a ON a.id = svc.asset_id
WHERE a.type='service' AND a.service_type='other' AND a.port=443
  AND a.domain='web.dual.example.test'`).Scan(&serviceCount); err != nil {
		t.Fatalf("count ensured http service: %v", err)
	}
	if serviceCount != 1 {
		t.Fatalf("ensured http service rows = %d, want 1", serviceCount)
	}

	// Re-running every upsert must update in place, never duplicate details.
	if _, err := store.UpsertRootDomain(UpsertRootDomainReq{Domain: "dual.example.test", ICP: "ICP-DUAL-2"}); err != nil {
		t.Fatalf("re-upsert root: %v", err)
	}
	if _, err := store.UpsertIP(UpsertIPReq{IP: "10.0.0.5", City: "Shanghai"}); err != nil {
		t.Fatalf("re-upsert ip: %v", err)
	}
	if _, err := store.UpsertSubdomain(UpsertSubdomainReq{
		Domain: "www.dual.example.test", RecordType: "A", RecordValue: []string{"10.0.0.5"},
	}); err != nil {
		t.Fatalf("re-upsert subdomain: %v", err)
	}
	if _, err := store.UpsertApp(UpsertAppReq{Name: "DualApp", BundleID: "com.dual.app", Category: "portal"}); err != nil {
		t.Fatalf("re-upsert app: %v", err)
	}
	if _, err := store.UpsertHTTPService(UpsertHTTPServiceReq{URL: "https://web.dual.example.test/login"}); err != nil {
		t.Fatalf("re-upsert http service: %v", err)
	}
	if _, err := store.UpsertOtherService(UpsertOtherServiceReq{IP: "10.0.0.5", Port: 22, ServiceName: "ssh"}); err != nil {
		t.Fatalf("re-upsert other service: %v", err)
	}
	if _, err := store.UpsertEndpoint(UpsertEndpointReq{
		URL: "https://api.dual.example.test/v1/users", Method: "POST",
	}); err != nil {
		t.Fatalf("re-upsert endpoint: %v", err)
	}
	for _, tc := range want {
		if n := detailRowCount(t, d, tc.table, tc.id); n != 1 {
			t.Fatalf("%s detail rows after re-upsert = %d, want 1", tc.name, n)
		}
	}
	var rootICP string
	if err := d.QueryRow(`SELECT icp FROM asset_root_domains WHERE asset_id = ?1`, rootID).Scan(&rootICP); err != nil {
		t.Fatalf("root icp: %v", err)
	}
	if rootICP != "ICP-DUAL-2" {
		t.Fatalf("root icp = %q, want updated ICP-DUAL-2", rootICP)
	}

	// Legacy fields remain readable through the existing DTO/DSL.
	assets, err := store.GetByIDs([]int64{httpID, sshID})
	if err != nil {
		t.Fatalf("get legacy fields: %v", err)
	}
	if len(assets) != 2 {
		t.Fatalf("assets = %d, want 2", len(assets))
	}
	byID := map[int64]*Asset{}
	for _, a := range assets {
		byID[a.ID] = a
	}
	if byID[httpID].URL != "https://web.dual.example.test/login" || byID[httpID].ServiceName != "HTTPS" {
		t.Fatalf("http legacy fields = %+v", byID[httpID])
	}
	if byID[sshID].Port == nil || *byID[sshID].Port != 22 || byID[sshID].ServiceName != "ssh" {
		t.Fatalf("ssh legacy fields = %+v", byID[sshID])
	}
	hits, err := store.QueryDSL(`service_name=ssh`, "", 0, 50, 0)
	if err != nil {
		t.Fatalf("legacy dsl: %v", err)
	}
	if !asset360HasID(hits, sshID) {
		t.Fatalf("service_name=ssh did not return %d", sshID)
	}

	// Ops writes maintain the count projections on the asset root.
	task, err := d.CreateTask("dual-write ops", "projection counts", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := store.UpsertAssetPrivilege(AssetPrivilegeInput{
		TaskID: task.ID, AssetID: ipID, Account: "root", PrivilegeLevel: "root", Status: "active",
	}); err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}
	if _, err := store.UpsertAssetFoothold(AssetFootholdInput{
		TaskID: task.ID, AssetID: ipID, Mechanism: "cron", Name: "persist", Status: "active",
	}); err != nil {
		t.Fatalf("upsert foothold: %v", err)
	}
	if _, err := store.UpsertAssetAccessPath(AssetAccessPathInput{
		TaskID: task.ID, Name: "vpn", PathType: "vpn", TargetAssetID: ipID,
		Status: "available", Availability: "available",
	}); err != nil {
		t.Fatalf("upsert access path: %v", err)
	}
	var privilegeCount, footholdCount, accessPathCount int
	if err := d.QueryRow(`
SELECT privilege_count, foothold_count, access_path_count
FROM assets WHERE id = ?1`, ipID).Scan(&privilegeCount, &footholdCount, &accessPathCount); err != nil {
		t.Fatalf("load projections: %v", err)
	}
	if privilegeCount != 1 || footholdCount != 1 || accessPathCount != 1 {
		t.Fatalf("ops projections = %d/%d/%d, want 1/1/1", privilegeCount, footholdCount, accessPathCount)
	}
}

func TestUpdateAssetAnnotationWritesStatus(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	id, err := store.UpsertRootDomain(UpsertRootDomainReq{Domain: "annot-status.test"})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	alive := "alive"
	if err := store.UpdateAssetAnnotation(id, AssetAnnotation{AssetStatus: &alive}); err != nil {
		t.Fatalf("annotate alive: %v", err)
	}
	var online string
	if err := d.QueryRow(`SELECT online_status FROM asset_status WHERE asset_id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load asset_status: %v", err)
	}
	if online != "online" {
		t.Fatalf("asset_status.online_status = %q, want online", online)
	}
	if err := d.QueryRow(`SELECT online_status FROM assets WHERE id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load projection: %v", err)
	}
	if online != "online" {
		t.Fatalf("assets.online_status = %q, want online", online)
	}
	var events int
	if err := d.QueryRow(`SELECT count(*) FROM asset_status_events WHERE asset_id = ?1 AND event_type = 'status_changed'`, id).Scan(&events); err != nil {
		t.Fatalf("count events: %v", err)
	}
	if events != 1 {
		t.Fatalf("status events = %d, want 1", events)
	}

	offline := "offline"
	if err := store.UpdateAssetAnnotation(id, AssetAnnotation{AssetStatus: &offline}); err != nil {
		t.Fatalf("annotate offline: %v", err)
	}
	if err := d.QueryRow(`SELECT online_status FROM asset_status WHERE asset_id = ?1`, id).Scan(&online); err != nil {
		t.Fatalf("load offline status: %v", err)
	}
	if online != "offline" {
		t.Fatalf("asset_status.online_status after offline = %q", online)
	}
	if err := d.QueryRow(`SELECT count(*) FROM asset_status_events WHERE asset_id = ?1 AND event_type = 'status_changed'`, id).Scan(&events); err != nil {
		t.Fatalf("count offline events: %v", err)
	}
	if events != 2 {
		t.Fatalf("status events after offline = %d, want 2", events)
	}
}
