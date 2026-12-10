package nday

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func seedDoc(t *testing.T, s *Store) int64 {
	t.Helper()
	res, err := s.db.Exec(`INSERT INTO docs(source,title,cve,rel_path,body)
VALUES('writeup','Confluence RCE','CVE-2022-26134','fixture/confluence.md','body')`)
	if err != nil {
		t.Fatal(err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func TestCreatePocWritesFileAndHash(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	v := StaticValidate(validPocFixture)
	if !v.OK {
		t.Fatalf("fixture invalid: %+v", v)
	}
	p, err := s.CreatePoc(docID, "Confluence RCE", validPocFixture, "ai", "CVE-2022-26134", "Confluence", v)
	if err != nil {
		t.Fatal(err)
	}
	if p.ID <= 0 || p.Status != "ready" || p.CodeHash != sha256Hex(validPocFixture) {
		t.Fatalf("poc = %+v", p)
	}
	path := filepath.Join(s.PocsDir(), p.CodePath)
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != validPocFixture {
		t.Fatalf("poc file content mismatch")
	}
	got, err := s.GetPoc(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Code != validPocFixture || got.DocID != docID || got.CVE != "CVE-2022-26134" {
		t.Fatalf("get poc = %+v", got)
	}
}

func TestCreatePocRejectsInvalidCode(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	bad := validPocFixture + "\nimport subprocess\n"
	p, err := s.CreatePoc(docID, "bad", bad, "ai", "", "", StaticValidate(bad))
	if err != nil {
		t.Fatal(err)
	}
	if p.Status != "invalid" {
		t.Fatalf("invalid code status = %q, want invalid", p.Status)
	}
	if _, err := s.GetPoc(p.ID); err != nil {
		t.Fatalf("invalid poc should still be stored for editing: %v", err)
	}
}

func TestUpdatePocChangesHashAndStatus(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	p, err := s.CreatePoc(docID, "p", validPocFixture, "ai", "", "", StaticValidate(validPocFixture))
	if err != nil {
		t.Fatal(err)
	}
	updatedCode := strings.Replace(validPocFixture, `"not triggered"`, `"not triggered v2"`, 1)
	v := StaticValidate(updatedCode)
	if !v.OK {
		t.Fatalf("updated fixture invalid: %+v", v)
	}
	up, err := s.UpdatePoc(p.ID, "p2", updatedCode, "ready", v)
	if err != nil {
		t.Fatal(err)
	}
	if up.Name != "p2" || up.CodeHash != sha256Hex(updatedCode) || up.Status != "ready" {
		t.Fatalf("updated = %+v", up)
	}
	body, _ := os.ReadFile(filepath.Join(s.PocsDir(), up.CodePath))
	if string(body) != updatedCode {
		t.Fatal("updated code not written")
	}

	bad := updatedCode + "\nimport ctypes\n"
	up, err = s.UpdatePoc(p.ID, "p2", bad, "ready", StaticValidate(bad))
	if err != nil {
		t.Fatal(err)
	}
	if up.Status != "invalid" {
		t.Fatalf("invalid update status = %q, want invalid", up.Status)
	}
	if _, err := s.UpdatePoc(p.ID, "p2", updatedCode, "bogus", StaticValidate(updatedCode)); err == nil {
		t.Fatal("unknown status accepted")
	}
}

func TestListPocsFilters(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	secondDoc, _ := s.db.Exec(`INSERT INTO docs(source,title,rel_path,body) VALUES('writeup','Other','fixture/other.md','body')`)
	secondID, _ := secondDoc.LastInsertId()
	a, _ := s.CreatePoc(docID, "a", validPocFixture, "ai", "CVE-2022-26134", "Confluence", StaticValidate(validPocFixture))
	b, _ := s.CreatePoc(secondID, "b", validPocFixture, "manual", "CVE-2021-1", "Other", StaticValidate(validPocFixture))
	if _, err := s.UpdatePoc(b.ID, "b", validPocFixture, "disabled", StaticValidate(validPocFixture)); err != nil {
		t.Fatal(err)
	}
	all, err := s.ListPocs(PocFilter{Page: 1, PageSize: 20})
	if err != nil || len(all) != 2 {
		t.Fatalf("all = %+v, %v", all, err)
	}
	byDoc, err := s.ListPocs(PocFilter{DocID: docID, Page: 1, PageSize: 20})
	if err != nil || len(byDoc) != 1 || byDoc[0].ID != a.ID {
		t.Fatalf("by doc = %+v, %v", byDoc, err)
	}
	byStatus, err := s.ListPocs(PocFilter{Status: "disabled", Page: 1, PageSize: 20})
	if err != nil || len(byStatus) != 1 || byStatus[0].ID != b.ID {
		t.Fatalf("by status = %+v, %v", byStatus, err)
	}
	byCVE, err := s.ListPocs(PocFilter{CVE: "CVE-2021-1", Page: 1, PageSize: 20})
	if err != nil || len(byCVE) != 1 || byCVE[0].ID != b.ID {
		t.Fatalf("by cve = %+v, %v", byCVE, err)
	}
}
