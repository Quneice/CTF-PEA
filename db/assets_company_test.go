package db

import (
	"fmt"
	"testing"
	"time"
)

// =====================================================================
// 显式公司归属(导入指定公司):5 类 upsert 带 CompanyID → explicit 归属,
// 既有 explicit 不可被夺走,scope 行可被显式导入接管,级联行随传播。
// 参考 UpsertAppReq 的 explicit 先例。
// =====================================================================

// companyAttributionOf 读取资产行的公司归属(company_id 可空)。
func companyAttributionOf(t *testing.T, d *DB, id int64) (int64, string) {
	t.Helper()
	var cid *int64
	var src string
	if err := d.QueryRow(`SELECT company_id, company_source FROM assets WHERE id=?1`, id).Scan(&cid, &src); err != nil {
		t.Fatal(err)
	}
	if cid == nil {
		return 0, src
	}
	return *cid, src
}

func mustCompany(t *testing.T, cs *CompanyStore, name string, rules []ScopeInput) int64 {
	t.Helper()
	id, _, _, _, _, err := cs.CreateCompanyWithScope(name, "", rules, "test")
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// TestUpsertExplicitCompanyFresh:5 类资产带显式 CompanyID 新建 → explicit。
func TestUpsertExplicitCompanyFresh(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	coID := mustCompany(t, cs, fmt.Sprintf("Explicit Co %d", stamp), nil)
	cid := coID

	cases := []struct {
		name   string
		insert func() (int64, error)
	}{
		{"root_domain", func() (int64, error) {
			return as.UpsertRootDomain(UpsertRootDomainReq{Domain: fmt.Sprintf("fresh-%d.example", stamp), CompanyID: &cid})
		}},
		{"subdomain", func() (int64, error) {
			return as.UpsertSubdomain(UpsertSubdomainReq{Domain: fmt.Sprintf("sub.fresh-%d.example", stamp), CompanyID: &cid})
		}},
		{"http", func() (int64, error) {
			return as.UpsertHTTPService(UpsertHTTPServiceReq{URL: fmt.Sprintf("http://fresh-%d.example/", stamp), CompanyID: &cid})
		}},
		{"other", func() (int64, error) {
			return as.UpsertOtherService(UpsertOtherServiceReq{Domain: fmt.Sprintf("svc.fresh-%d.example", stamp), Port: 8080, ServiceName: "tcp", CompanyID: &cid})
		}},
		{"ip", func() (int64, error) {
			return as.UpsertIP(UpsertIPReq{IP: fmt.Sprintf("10.77.%d.1", stamp%250), CompanyID: &cid})
		}},
		{"endpoint", func() (int64, error) {
			return as.UpsertEndpoint(UpsertEndpointReq{URL: fmt.Sprintf("http://ep.fresh-%d.example/api", stamp), Method: "GET", CompanyID: &cid})
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			id, err := tc.insert()
			if err != nil {
				t.Fatal(err)
			}
			got, src := companyAttributionOf(t, d, id)
			if got != coID || src != "explicit" {
				t.Errorf("company=(%d,%s), want (%d,explicit)", got, src, coID)
			}
		})
	}
}

// TestUpsertExplicitClaimsScopeRow:scope 自动归属的行可被显式导入接管。
func TestUpsertExplicitClaimsScopeRow(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	domain := fmt.Sprintf("claimed-%d.example", stamp)
	scopeCo := mustCompany(t, cs, fmt.Sprintf("Scope Co %d", stamp), []ScopeInput{{Kind: "domain", Value: domain}})
	explCo := mustCompany(t, cs, fmt.Sprintf("Claimer Co %d", stamp), nil)

	seedID, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: domain})
	if err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, seedID); got != scopeCo || src != "scope" {
		t.Fatalf("seed attribution=(%d,%s), want (%d,scope)", got, src, scopeCo)
	}

	cid := explCo
	id2, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: domain, CompanyID: &cid})
	if err != nil {
		t.Fatal(err)
	}
	if id2 != seedID {
		t.Fatalf("expected same row on conflict, got %d vs %d", id2, seedID)
	}
	if got, src := companyAttributionOf(t, d, id2); got != explCo || src != "explicit" {
		t.Errorf("after explicit import company=(%d,%s), want (%d,explicit)", got, src, explCo)
	}
}

// TestUpsertExplicitKeptAgainstOtherExplicit:既有 explicit 归属不可被另一次
// 显式导入夺走(显式导入只接管 scope/无归属行)。
func TestUpsertExplicitKeptAgainstOtherExplicit(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	domain := fmt.Sprintf("owned-%d.example", stamp)
	ownerCo := mustCompany(t, cs, fmt.Sprintf("Owner Co %d", stamp), nil)
	attackerCo := mustCompany(t, cs, fmt.Sprintf("Attacker Co %d", stamp), nil)

	ownerID := coPtr(ownerCo)
	seedID, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: domain, CompanyID: ownerID})
	if err != nil {
		t.Fatal(err)
	}

	aID := attackerCo
	if _, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: domain, CompanyID: &aID}); err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, seedID); got != ownerCo || src != "explicit" {
		t.Errorf("explicit row was stolen: company=(%d,%s), want (%d,explicit)", got, src, ownerCo)
	}
}

func coPtr(id int64) *int64 { return &id }

// TestUpsertSubdomainExplicitCascade:子域显式导入 → 级联 root_domain 行、
// A 记录展开的 ip 行同样 explicit。
func TestUpsertSubdomainExplicitCascade(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	root := fmt.Sprintf("subcasc-%d.example", stamp)
	coID := mustCompany(t, cs, fmt.Sprintf("Cascade Co %d", stamp), nil)
	cid := coID

	ip := fmt.Sprintf("10.78.%d.1", stamp%250)
	id, err := as.UpsertSubdomain(UpsertSubdomainReq{
		Domain: "a." + root, RecordType: "A", RecordValue: []string{ip}, CompanyID: &cid,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, id); got != coID || src != "explicit" {
		t.Errorf("subdomain company=(%d,%s), want (%d,explicit)", got, src, coID)
	}

	var rootID int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE type='root_domain' AND domain=?1`, root).Scan(&rootID); err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, rootID); got != coID || src != "explicit" {
		t.Errorf("cascaded root_domain company=(%d,%s), want (%d,explicit)", got, src, coID)
	}

	var ipID int64
	if err := d.QueryRow(`SELECT id FROM assets WHERE type='ip' AND ip=?1`, ip).Scan(&ipID); err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, ipID); got != coID || src != "explicit" {
		t.Errorf("cascaded ip company=(%d,%s), want (%d,explicit)", got, src, coID)
	}
}

// TestUpsertHTTPExplicitCascade:HTTP 服务显式导入 → linkHostAssets 建的
// root_domain/subdomain 行与 ip 行同样 explicit。
func TestUpsertHTTPExplicitCascade(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	root := fmt.Sprintf("httpcasc-%d.example", stamp)
	coID := mustCompany(t, cs, fmt.Sprintf("HTTP Co %d", stamp), nil)
	cid := coID

	ip := fmt.Sprintf("10.79.%d.1", stamp%250)
	id, err := as.UpsertHTTPService(UpsertHTTPServiceReq{
		URL: fmt.Sprintf("http://a.%s:8080/", root), IP: ip, CompanyID: &cid,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, id); got != coID || src != "explicit" {
		t.Errorf("http company=(%d,%s), want (%d,explicit)", got, src, coID)
	}

	for _, tc := range []struct{ typ, keyCol, keyVal string }{
		{"root_domain", "domain", root},
		{"subdomain", "domain", "a." + root},
		{"ip", "ip", ip},
	} {
		var rowID int64
		q := fmt.Sprintf(`SELECT id FROM assets WHERE type='%s' AND %s=?1`, tc.typ, tc.keyCol)
		if err := d.QueryRow(q, tc.keyVal).Scan(&rowID); err != nil {
			t.Fatalf("%s row lookup: %v", tc.typ, err)
		}
		if got, src := companyAttributionOf(t, d, rowID); got != coID || src != "explicit" {
			t.Errorf("cascaded %s company=(%d,%s), want (%d,explicit)", tc.typ, got, src, coID)
		}
	}
}

// TestUpsertNilCompanyKeepsAutoAttribution:不传 CompanyID 时自动归属行为
// 不变(scope),防回归。
func TestUpsertNilCompanyKeepsAutoAttribution(t *testing.T) {
	d, as, cs := testSetup(t)
	defer d.Close()

	stamp := time.Now().UnixNano()
	domain := fmt.Sprintf("auto-%d.example", stamp)
	scopeCo := mustCompany(t, cs, fmt.Sprintf("Auto Co %d", stamp), []ScopeInput{{Kind: "domain", Value: domain}})

	id, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: domain})
	if err != nil {
		t.Fatal(err)
	}
	if got, src := companyAttributionOf(t, d, id); got != scopeCo || src != "scope" {
		t.Errorf("auto attribution=(%d,%s), want (%d,scope)", got, src, scopeCo)
	}
}
