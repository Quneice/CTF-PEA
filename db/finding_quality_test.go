package db

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

// TestRecordFindingDedupMergesWithinTask 证明同一任务内、同一漏洞类别 + 同一接口 +
// 同一参数 + 同一 payload 的重复上报会合并到原 finding，而不是制造多条记录。
func TestRecordFindingDedupMergesWithinTask(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()

	tk, err := d.CreateTask("finding dedup test", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)
	ctx := context.Background()

	base := RecordFindingInput{
		TaskID:       tk.ID,
		ExplorationID: tk.ExplorationID,
		Worker:       "worker-a",
		VulnClass:    "SQLi",
		Name:         "登录接口 SQL 注入",
		Severity:     "high",
		Summary:      "id 参数可注入",
		Evidence:     "payload one: ' OR 1=1--",
		Endpoint:     "https://TARGET.example.com:443/api/v1/login?debug=1#frag",
		Parameter:    "id",
		Payload:      "' OR 1=1--",
		Confidence:   "likely",
		EvidenceType: "output",
	}
	first, err := es.RecordFinding(ctx, base)
	if err != nil {
		t.Fatalf("first record: %v", err)
	}

	secondIn := base
	secondIn.Worker = "worker-b"
	secondIn.Evidence = "payload two: 1 AND SLEEP(5)"
	secondIn.Confidence = "confirmed"
	secondIn.EvidenceType = "time"
	second, err := es.RecordFinding(ctx, secondIn)
	if err != nil {
		t.Fatalf("second record: %v", err)
	}

	if second.FindingID != first.FindingID || second.NodeID != first.NodeID {
		t.Fatalf("expected merge into finding %d/node %d, got finding %d/node %d",
			first.FindingID, first.NodeID, second.FindingID, second.NodeID)
	}
	if !second.Merged {
		t.Fatal("expected merged=true for a duplicate report")
	}

	var count int
	if err := d.QueryRow(`SELECT count(*) FROM findings WHERE task_id=?1`, tk.ID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("duplicate report created %d findings, want 1", count)
	}

	f, err := d.GetFinding(first.FindingID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.Evidence, "payload one") || !strings.Contains(f.Evidence, "payload two") {
		t.Fatalf("merged evidence missing a payload: %q", f.Evidence)
	}
	if f.Confidence != "confirmed" {
		t.Fatalf("confidence = %q, want confirmed (highest wins)", f.Confidence)
	}
	if f.EvidenceType != "output" {
		t.Fatalf("evidence_type = %q, want output (first concrete evidence type kept)", f.EvidenceType)
	}
	if f.Endpoint != "https://target.example.com/api/v1/login?debug=1" {
		t.Fatalf("endpoint was not normalized: %q", f.Endpoint)
	}
	if f.Parameter != "id" {
		t.Fatalf("parameter = %q, want id", f.Parameter)
	}

	// A different parameter is a different defect: it must not merge.
	other := base
	other.Parameter = "username"
	third, err := es.RecordFinding(ctx, other)
	if err != nil {
		t.Fatal(err)
	}
	if third.FindingID == first.FindingID {
		t.Fatal("different parameter unexpectedly merged into the same finding")
	}
}

// TestRecordFindingWithoutStructuredTargetIsNotDeduped 证明缺少接口/参数时不做
// 猜测性合并——宁可多一条，也不能把不同漏洞误吞。
func TestRecordFindingWithoutStructuredTargetIsNotDeduped(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()

	tk, err := d.CreateTask("finding dedup unstructured", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)

	in := RecordFindingInput{TaskID: tk.ID, ExplorationID: tk.ExplorationID, Worker: "w", VulnClass: "XSS", Severity: "medium", Summary: "s", Evidence: "e"}
	a, err := es.RecordFinding(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	b, err := es.RecordFinding(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	if a.FindingID == b.FindingID {
		t.Fatal("unstructured findings must not be auto-merged")
	}
}

// TestRecordFindingGradeValidation 证明非法的 confidence/evidence_type 不会被
// 静默降级成默认值；空值才使用保守默认。
func TestRecordFindingGradeValidation(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("finding grade validation", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)
	base := RecordFindingInput{TaskID: tk.ID, ExplorationID: tk.ExplorationID, Worker: "w", VulnClass: "XSS", Severity: "medium", Summary: "s", Evidence: "e"}

	bad := base
	bad.Confidence = "certain"
	if _, err := es.RecordFinding(context.Background(), bad); err == nil {
		t.Fatal("unknown confidence was accepted")
	}
	bad = base
	bad.EvidenceType = "guess"
	if _, err := es.RecordFinding(context.Background(), bad); err == nil {
		t.Fatal("unknown evidence_type was accepted")
	}

	ok, err := es.RecordFinding(context.Background(), base)
	if err != nil {
		t.Fatal(err)
	}
	f, err := d.GetFinding(ok.FindingID)
	if err != nil {
		t.Fatal(err)
	}
	if f.Confidence != FindingConfidenceSuspected || f.EvidenceType != FindingEvidenceUnknown {
		t.Fatalf("empty grade defaults = %q/%q, want suspected/unknown", f.Confidence, f.EvidenceType)
	}
}

// TestEnsureFindingQualityColumnsMigratesLegacyTable 证明旧库只执行 CREATE TABLE
// IF NOT EXISTS 不会补列，因此启动迁移必须逐列 pragma 检查并补上新列与去重索引。
func TestEnsureFindingQualityColumnsMigratesLegacyTable(t *testing.T) {
	dsn := testDSN(t)
	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	if _, err := raw.Exec(`CREATE TABLE findings (id INTEGER PRIMARY KEY, task_id INTEGER)`); err != nil {
		t.Fatal(err)
	}
	conn, err := raw.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := ensureFindingQualityColumns(context.Background(), conn); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	for _, col := range []string{"endpoint", "parameter", "confidence", "evidence_type", "dedup_key"} {
		var n int
		if err := conn.QueryRowContext(context.Background(),
			`SELECT count(*) FROM pragma_table_info('findings') WHERE name=?1`, col).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("missing migrated column %q", col)
		}
	}
	if _, err := conn.ExecContext(context.Background(),
		`INSERT INTO findings(id,task_id,dedup_key) VALUES(1,7,'k'),(2,7,'k')`); err == nil {
		t.Fatal("dedup unique index was not created")
	}
}
