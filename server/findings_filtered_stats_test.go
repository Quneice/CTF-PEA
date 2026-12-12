package server

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestFindingStatsFiltersHTTP(t *testing.T) {
	s, recorded, request := trafficEvidenceServer(t)
	finding, err := s.m.pg.GetFinding(recorded.FindingID)
	if err != nil || finding == nil {
		t.Fatal("missing fixture finding", err)
	}
	filter := fmt.Sprintf("task_id=%d&severity=low&status=pending&vulnclass=TEST&q=bound&from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z", *finding.TaskID)
	for _, suffix := range []string{"", "&page=2&limit=1"} {
		r := request("GET", "/api/exploration/findings/stats?"+filter+suffix, "")
		var st db.FindingStats
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &st) != nil || st.Total != 1 || st.Low != 1 || st.High != 0 || st.Distinct == nil || st.Distinct.Total != 1 {
			t.Fatalf("status=%d stats=%s", r.Code, r.Body)
		}
	}
	r := request("GET", "/api/exploration/findings/stats?"+filter+"&asset_scope=__none__", "")
	if r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
	r = request("GET", fmt.Sprintf("/api/exploration/findings/stats?task_id=%d&severity=high", *finding.TaskID), "")
	var st db.FindingStats
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &st) != nil || st.Total != 0 || st.Distinct.Total != 0 {
		t.Fatalf("empty filtered stats=%s", r.Body)
	}
	if len(st.Tasks) == 0 || len(st.VulnClasses) == 0 {
		t.Fatal("empty result removed filter choices")
	}
}

// TestFindingFilterCompanyHTTP:列表与统计接口支持 company_id 查询参数 —— 语义为
// 「漏洞挂接的资产归属该公司」(资产页「查看漏洞」跳转与漏洞页公司下拉共用)。
func TestFindingFilterCompanyHTTP(t *testing.T) {
	s, recorded, request := trafficEvidenceServer(t)
	finding, err := s.m.pg.GetFinding(recorded.FindingID)
	if err != nil || finding == nil {
		t.Fatal("missing fixture finding", err)
	}

	coID, _, err := s.m.pg.Companies().UpsertCompany("Linkage HTTP Co", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.m.pg.Exec(`DELETE FROM companies WHERE id=?1`, coID) }) //nolint:errcheck

	var assetID int64
	if err := s.m.pg.QueryRow(
		`INSERT INTO assets(type, domain, root_domain, company_id, company_source)
		 VALUES ('root_domain','linkage-http.example','linkage-http.example',?1,'explicit') RETURNING id`, coID,
	).Scan(&assetID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.m.pg.Exec(`DELETE FROM assets WHERE id=?1`, assetID) }) //nolint:errcheck
	if _, err := s.m.pg.Exec(`UPDATE findings SET asset_ids=?1 WHERE id=?2`,
		fmt.Sprintf("[%d]", assetID), finding.ID); err != nil {
		t.Fatal(err)
	}

	// 命中:该公司的资产下确实有这条漏洞
	r := request("GET", fmt.Sprintf("/api/exploration/findings/stats?task_id=%d&company_id=%d", *finding.TaskID, coID), "")
	var st db.FindingStats
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &st) != nil || st.Total != 1 {
		t.Fatalf("company hit stats: status=%d body=%s", r.Code, r.Body)
	}
	// 列表同样生效
	r = request("GET", fmt.Sprintf("/api/exploration/findings?task_id=%d&company_id=%d", *finding.TaskID, coID), "")
	if r.Code != 200 || !strings.Contains(r.Body.String(), "TEST") {
		t.Fatalf("company hit list: status=%d body=%s", r.Code, r.Body)
	}
	// 无关公司:空
	r = request("GET", fmt.Sprintf("/api/exploration/findings/stats?task_id=%d&company_id=999999", *finding.TaskID), "")
	var empty db.FindingStats
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &empty) != nil || empty.Total != 0 {
		t.Fatalf("other company stats: status=%d body=%s", r.Code, r.Body)
	}
	// 非法 company_id 被忽略(不筛,等价于不传)
	r = request("GET", fmt.Sprintf("/api/exploration/findings/stats?task_id=%d&company_id=abc", *finding.TaskID), "")
	var all db.FindingStats
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &all) != nil || all.Total != 1 {
		t.Fatalf("invalid company_id stats: status=%d body=%s", r.Code, r.Body)
	}
}
