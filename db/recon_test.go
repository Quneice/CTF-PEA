package db

import "testing"

// TestReconStoreUpsertListDelete covers the recon_records store: job_id 幂等
// upsert、target/tool_id 过滤、DistinctTargets 聚合、HasJobID 去重、Delete。
func TestReconStoreUpsertListDelete(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	rs := d.Recon()

	rec := &ReconRecord{
		JobID:  "job-1",
		ToolID: "pentest.scan.dir-enum",
		Target: "http://127.0.0.1:8080",
		Params: map[string]any{"target_url": "http://127.0.0.1:8080/"},
		Summary: map[string]any{
			"rows": []any{map[string]any{"path": "admin", "status": 200.0}},
			"total": 1.0,
		},
		StdoutTail:   "[10:00] /admin 200",
		JobCreatedAt: "2026-12-02T10:00:00Z",
	}
	if err := rs.Upsert(rec); err != nil {
		t.Fatal(err)
	}
	// 首次写入后立即校验 JSON 列往返。
	firstRows, err := rs.List(rec.Target, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(firstRows) != 1 {
		t.Fatalf("首次 upsert want 1 行, got %d", len(firstRows))
	}
	if firstRows[0].Params["target_url"] != "http://127.0.0.1:8080/" {
		t.Fatalf("params 往返失真: %v", firstRows[0].Params)
	}
	if firstRows[0].StdoutTail != rec.StdoutTail {
		t.Fatalf("stdout_tail 往返失真: %q", firstRows[0].StdoutTail)
	}

	// 同 job_id 二次 upsert：更新而非新增，summary 覆盖（全字段覆盖语义，
	// 未传 params 则覆盖为空——同步器总是传完整记录）。
	update := &ReconRecord{
		JobID: "job-1", ToolID: rec.ToolID, Target: rec.Target,
		Summary:      map[string]any{"total": 2.0},
		JobCreatedAt: rec.JobCreatedAt,
	}
	if err := rs.Upsert(update); err != nil {
		t.Fatal(err)
	}
	rows, err := rs.List(rec.Target, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("同 job_id 二次 upsert 后 want 1 行, got %d", len(rows))
	}
	if got, ok := rows[0].Summary["total"].(float64); !ok || got != 2 {
		t.Fatalf("summary 未被覆盖: %v", rows[0].Summary)
	}

	// 同目标第二工具 + 不同目标各一条。
	seed := []*ReconRecord{
		{JobID: "job-2", ToolID: "pentest.scan.port-scan", Target: rec.Target, Summary: map[string]any{"ports": []any{}}, JobCreatedAt: "2026-12-02T11:00:00Z"},
		{JobID: "job-3", ToolID: "pentest.scan.port-scan", Target: "192.168.1.0/24", RootDomain: "", Summary: map[string]any{"ports": []any{}}, JobCreatedAt: "2026-12-02T09:00:00Z"},
	}
	for _, r := range seed {
		if err := rs.Upsert(r); err != nil {
			t.Fatal(err)
		}
	}

	targets, err := rs.DistinctTargets()
	if err != nil {
		t.Fatal(err)
	}
	if len(targets) != 2 {
		t.Fatalf("want 2 个目标, got %d: %+v", len(targets), targets)
	}
	first := targets[0]
	if first.Target != rec.Target || first.Tools != 2 || first.LastSeen != "2026-12-02T11:00:00Z" {
		t.Fatalf("聚合/排序不符: %+v", first)
	}
	if targets[1].Target != "192.168.1.0/24" {
		t.Fatalf("第二目标排序不符: %+v", targets[1])
	}

	// tool_id 过滤。
	ports, err := rs.List("", "pentest.scan.port-scan", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(ports) != 2 {
		t.Fatalf("tool 过滤 want 2, got %d", len(ports))
	}

	// limit + 新到旧排序：job-2(11:00) → job-1(10:00)。
	limited, err := rs.List("", "", 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(limited) != 2 || limited[0].JobID != "job-2" || limited[1].JobID != "job-1" {
		t.Fatalf("limit 排序不符: %+v", limited)
	}

	// HasJobID 去重查询。
	if ok, err := rs.HasJobID("job-1"); err != nil || !ok {
		t.Fatalf("HasJobID(job-1)=%v err=%v, want true", ok, err)
	}
	if ok, err := rs.HasJobID("missing"); err != nil || ok {
		t.Fatalf("HasJobID(missing)=%v err=%v, want false", ok, err)
	}

	// Delete。
	if err := rs.Delete("job-2"); err != nil {
		t.Fatal(err)
	}
	rows, _ = rs.List(rec.Target, "", 50)
	if len(rows) != 1 || rows[0].JobID != "job-1" {
		t.Fatalf("Delete 后剩余不符: %+v", rows)
	}

	// 墓碑：Delete 过的 job 标记为已删除（同步器据此跳过,防止复活）；重复 Delete 幂等。
	if deleted, err := rs.IsDeleted("job-2"); err != nil || !deleted {
		t.Fatalf("IsDeleted(job-2)=%v err=%v, want true", deleted, err)
	}
	if err := rs.Delete("job-2"); err != nil {
		t.Fatalf("重复 Delete 应幂等: %v", err)
	}
	if deleted, err := rs.IsDeleted("job-1"); err != nil || deleted {
		t.Fatalf("IsDeleted(job-1)=%v err=%v, want false", deleted, err)
	}
}

// TestAssetStoreReconAccessor 保证 agent 侧 t.as.Recon() 可达。
func TestAssetStoreReconAccessor(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	as := d.Assets()
	if as.Recon() == nil {
		t.Fatal("AssetStore.Recon() 返回 nil")
	}
}
