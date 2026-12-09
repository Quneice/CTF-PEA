package db

import "testing"

func TestUpsertSegmentIdempotent(t *testing.T) {
	d := openNetworkTestDB(t)
	companyID, _, err := d.Companies().UpsertCompany("分段测试公司", "")
	if err != nil {
		t.Fatalf("company: %v", err)
	}
	first, err := d.Assets().Network().UpsertSegment(SegmentReq{
		CompanyID: &companyID, CIDR: "10.0.0.0/24", Label: "办公网", Layer: "internal",
		Source: "recon", Confidence: "observed",
	})
	if err != nil {
		t.Fatalf("first upsert: %v", err)
	}
	second, err := d.Assets().Network().UpsertSegment(SegmentReq{
		CompanyID: &companyID, CIDR: "10.0.0.0/24", Label: "办公网-改", Layer: "internal",
		Source: "recon", Confidence: "observed",
	})
	if err != nil {
		t.Fatalf("second upsert: %v", err)
	}
	if first != second {
		t.Fatalf("ids = %d, %d; want same", first, second)
	}
	var count int
	if err := d.QueryRow(`SELECT count(*) FROM network_segments WHERE company_id=?1 AND cidr='10.0.0.0/24'`, companyID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("count = %d, want 1", count)
	}
	seg, err := d.Assets().Network().GetSegment(first)
	if err != nil || seg == nil {
		t.Fatalf("get segment: %v %+v", err, seg)
	}
	if seg.Label != "办公网-改" {
		t.Fatalf("label = %q, want 办公网-改", seg.Label)
	}
}

func TestUpsertSegmentValidatesCIDRAndLayer(t *testing.T) {
	d := openNetworkTestDB(t)
	n := d.Assets().Network()
	if _, err := n.UpsertSegment(SegmentReq{CIDR: "10.0.0.0/33", Layer: "internal"}); err == nil {
		t.Fatal("invalid CIDR accepted")
	}
	if _, err := n.UpsertSegment(SegmentReq{CIDR: "10.0.0.0/24", Layer: "dmz"}); err == nil {
		t.Fatal("invalid layer accepted")
	}
	if _, err := n.UpsertSegment(SegmentReq{CIDR: "10.0.0.0/24", Layer: "internal", Confidence: "maybe"}); err == nil {
		t.Fatal("invalid confidence accepted")
	}
	if _, err := n.UpsertSegment(SegmentReq{CIDR: "10.0.0.0/24", Layer: "internal"}); err != nil {
		t.Fatalf("valid segment rejected: %v", err)
	}
}

func TestListSegmentsByCompanyAndTask(t *testing.T) {
	d := openNetworkTestDB(t)
	n := d.Assets().Network()
	companyA, _, err := d.Companies().UpsertCompany("分段公司 A", "")
	if err != nil {
		t.Fatal(err)
	}
	companyB, _, err := d.Companies().UpsertCompany("分段公司 B", "")
	if err != nil {
		t.Fatal(err)
	}
	task, err := d.CreateTask("分段任务", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := n.UpsertSegment(SegmentReq{CompanyID: &companyA, CIDR: "10.1.0.0/24", Layer: "internal"}); err != nil {
		t.Fatal(err)
	}
	if _, err := n.UpsertSegment(SegmentReq{CompanyID: &companyB, CIDR: "10.2.0.0/24", Layer: "internal"}); err != nil {
		t.Fatal(err)
	}
	if _, err := n.UpsertSegment(SegmentReq{CIDR: "10.3.0.0/24", Layer: "internal", SourceTaskID: task.ID}); err != nil {
		t.Fatal(err)
	}

	byCompany, err := n.ListSegments(&companyA, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(byCompany) != 1 || byCompany[0].CIDR != "10.1.0.0/24" {
		t.Fatalf("by company = %+v", byCompany)
	}
	byTask, err := n.ListSegments(nil, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(byTask) != 1 || byTask[0].CIDR != "10.3.0.0/24" {
		t.Fatalf("by task = %+v", byTask)
	}
	all, err := n.ListSegments(nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 3 {
		t.Fatalf("all = %d, want 3", len(all))
	}
}
