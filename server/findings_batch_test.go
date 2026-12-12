package server

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

func TestBatchPatchFindingsByFilterAndIDs(t *testing.T) {
	s, _, request := trafficEvidenceServer(t)
	pg := s.m.pg
	vc := fmt.Sprintf("__batch_api_%d__", time.Now().UnixNano())
	defer pg.Exec(`DELETE FROM findings WHERE vulnclass IN (?1, ?2)`, vc, vc+"_other")

	id1, err := pg.AddFinding(0, 0, vc, "A", db.SeverityHigh, "summary A", "", "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	id2, err := pg.AddFinding(0, 0, vc, "B", db.SeverityMedium, "summary B", "", "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	otherID, err := pg.AddFinding(0, 0, vc+"_other", "C", db.SeverityLow, "summary C", "", "test", nil)
	if err != nil {
		t.Fatal(err)
	}

	// 筛选范围:服务端按 vulnclass 解析出 2 条,只改这 2 条。
	r := request("PATCH", "/api/exploration/findings/batch?vulnclass="+vc,
		`{"all":true,"status":"confirmed","severity":"critical"}`)
	if r.Code != 200 {
		t.Fatalf("batch by filter status=%d body=%s", r.Code, r.Body)
	}
	var out struct {
		Updated int `json:"updated"`
		Matched int `json:"matched"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Updated != 2 || out.Matched != 2 {
		t.Fatalf("batch by filter = %+v, want updated/matched 2", out)
	}
	for _, id := range []int64{id1, id2} {
		var status, severity string
		if err := pg.QueryRow(`SELECT status, severity FROM findings WHERE id=?1`, id).Scan(&status, &severity); err != nil {
			t.Fatal(err)
		}
		if status != db.FindingConfirmed || severity != db.SeverityCritical {
			t.Fatalf("finding %d = %s/%s, want confirmed/critical", id, status, severity)
		}
	}
	var otherStatus string
	if err := pg.QueryRow(`SELECT status FROM findings WHERE id=?1`, otherID).Scan(&otherStatus); err != nil {
		t.Fatal(err)
	}
	if otherStatus != db.FindingPending {
		t.Fatalf("out-of-scope finding status = %q, want pending", otherStatus)
	}

	// 显式 ids 优先于筛选:只改 id1。
	r = request("PATCH", "/api/exploration/findings/batch?vulnclass="+vc,
		fmt.Sprintf(`{"ids":[%d],"status":"ignored"}`, id1))
	if r.Code != 200 {
		t.Fatalf("batch by ids status=%d body=%s", r.Code, r.Body)
	}
	if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Updated != 1 || out.Matched != 1 {
		t.Fatalf("batch by ids = %+v, want 1", out)
	}
	if err := pg.QueryRow(`SELECT status FROM findings WHERE id=?1`, id1).Scan(&otherStatus); err != nil {
		t.Fatal(err)
	}
	if otherStatus != db.FindingIgnored {
		t.Fatalf("id1 status = %q, want ignored", otherStatus)
	}

	// 「全选筛选结果」先解析出当前筛选下的全部 id。
	r = request("GET", "/api/exploration/findings/ids?vulnclass="+vc, "")
	if r.Code != 200 {
		t.Fatalf("finding ids status=%d body=%s", r.Code, r.Body)
	}
	var idsOut struct {
		IDs []int64 `json:"ids"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &idsOut); err != nil {
		t.Fatal(err)
	}
	if len(idsOut.IDs) != 2 || idsOut.IDs[0] != id1 || idsOut.IDs[1] != id2 {
		t.Fatalf("finding ids = %v, want [%d %d]", idsOut.IDs, id1, id2)
	}

	// 校验:非法状态、缺少 ids/all、空更新都拒绝。
	for _, tc := range []struct {
		name string
		body string
	}{
		{"bad status", `{"all":true,"status":"bogus"}`},
		{"no scope", `{"status":"confirmed"}`},
		{"no update", `{"all":true}`},
	} {
		r = request("PATCH", "/api/exploration/findings/batch?vulnclass="+vc, tc.body)
		if r.Code != 400 {
			t.Fatalf("%s: status=%d body=%s", tc.name, r.Code, r.Body)
		}
	}
}
