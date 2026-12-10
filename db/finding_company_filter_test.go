package db

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestFindingFilterByCompany(t *testing.T) {
	d := openNetworkTestDB(t)
	as := d.Assets()
	vc := fmt.Sprintf("__test_company_filter_%d__", time.Now().UnixNano())
	defer d.Exec(`DELETE FROM findings WHERE vulnclass=?1`, vc)

	companyA, _, err := d.Companies().UpsertCompany("筛选测试甲公司", "")
	if err != nil {
		t.Fatal(err)
	}
	companyB, _, err := d.Companies().UpsertCompany("筛选测试乙公司", "")
	if err != nil {
		t.Fatal(err)
	}
	rootA, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: "company-a.example.com", CompanyID: &companyA})
	if err != nil {
		t.Fatal(err)
	}
	rootB, err := as.UpsertRootDomain(UpsertRootDomainReq{Domain: "company-b.example.com", CompanyID: &companyB})
	if err != nil {
		t.Fatal(err)
	}

	idA, err := d.AddFinding(0, 0, vc, "A 公司的漏洞", SeverityHigh, "s", "", "test", []int64{rootA})
	if err != nil {
		t.Fatal(err)
	}
	idB, err := d.AddFinding(0, 0, vc, "B 公司的漏洞", SeverityHigh, "s", "", "test", []int64{rootB})
	if err != nil {
		t.Fatal(err)
	}
	noAsset, err := d.AddFinding(0, 0, vc, "未关联资产", SeverityLow, "s", "", "test", nil)
	if err != nil {
		t.Fatal(err)
	}

	items, total, err := d.ListFindingsPage(FindingFilter{VulnClass: vc, CompanyID: companyA}, 1, 50)
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(items) != 1 || items[0].ID != idA {
		t.Fatalf("companyA page = total %d items %v, want only %d", total, findingIDs(items), idA)
	}
	ids, err := d.ListFindingIDs(FindingFilter{VulnClass: vc, CompanyID: companyB})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids, []int64{idB}) {
		t.Fatalf("companyB ids = %v, want [%d]", ids, idB)
	}
	// 0 = 不过滤(包含未关联资产的发现)
	all, err := d.ListFindingIDs(FindingFilter{VulnClass: vc})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 {
		t.Fatalf("unfiltered ids = %v, want 3", all)
	}
	_ = noAsset
}

func findingIDs(items []*DBFinding) []int64 {
	out := make([]int64, 0, len(items))
	for _, it := range items {
		out = append(out, it.ID)
	}
	return out
}
