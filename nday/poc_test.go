package nday

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func seedDoc(t *testing.T, s *Store) int64 {
	t.Helper()
	res, err := s.db.Exec(`INSERT INTO docs(source,category,category_code,vendor,vendor_code,title,cve,rel_path,body)
VALUES('writeup','后台管理系统','Z201','银达汇智智慧综合管理平台','S15','Confluence RCE','CVE-2022-26134',
'Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence.md','body')`)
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
	p, err := s.CreatePoc(docID, "Confluence RCE", validPocFixture, "ai", "CVE-2022-26134", "Confluence", PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	if p.ID <= 0 || p.Status != "ready" || p.CodeHash != sha256Hex(validPocFixture) {
		t.Fatalf("poc = %+v", p)
	}
	wantPath := "python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence.py"
	if p.CodePath != wantPath || p.CategoryCode != "Z201" || p.VendorCode != "S15" || p.NDCode != "ND003" || p.Language != PocLanguagePython {
		t.Fatalf("poc path/meta = %q %+v", p.CodePath, p)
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
	p, err := s.CreatePoc(docID, "bad", bad, "ai", "", "", PocLanguagePython, StaticValidate(bad))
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
	p, err := s.CreatePoc(docID, "p", validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture))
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

const testNucleiPoc = `id: ND003_test
info:
  name: fixture
  author: ctf-pentest
  severity: high
http:
  - raw:
      - |
        GET / HTTP/1.1
        Host: {{Hostname}}
    matchers:
      - type: status
        status:
          - 200
`

func TestCreatePocNucleiLanguage(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	p, err := s.CreatePoc(docID, "nuclei fixture", testNucleiPoc, "ai", "CVE-2022-26134", "Confluence", PocLanguageNuclei, ValidateNucleiYAML(testNucleiPoc))
	if err != nil {
		t.Fatal(err)
	}
	if p.Language != PocLanguageNuclei || p.Status != PocReady {
		t.Fatalf("poc = %+v", p)
	}
	if want := "nuclei/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence.yaml"; p.CodePath != want {
		t.Fatalf("path = %q, want %q", p.CodePath, want)
	}
	body, err := os.ReadFile(filepath.Join(s.PocsDir(), filepath.FromSlash(p.CodePath)))
	if err != nil || string(body) != testNucleiPoc {
		t.Fatalf("poc file = %q, %v", body, err)
	}
}

func TestCreatePocPathCollisionAppendsSuffix(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	v := StaticValidate(validPocFixture)
	first, err := s.CreatePoc(docID, "one", validPocFixture, "ai", "", "", PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreatePoc(docID, "two", validPocFixture, "ai", "", "", PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.TrimSuffix(first.CodePath, ".py") + "-2.py"
	if second.CodePath != want {
		t.Fatalf("collision path = %q, want %q", second.CodePath, want)
	}
}

func TestOpenMigratesLegacyPocsColumns(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nday.db")
	raw, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path))
	if err != nil {
		t.Fatal(err)
	}
	legacy := []string{
		`CREATE TABLE docs (id INTEGER PRIMARY KEY, source TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
		 category_code TEXT NOT NULL DEFAULT '', vendor TEXT NOT NULL DEFAULT '', vendor_code TEXT NOT NULL DEFAULT '',
		 title TEXT NOT NULL, cve TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
		 rel_path TEXT NOT NULL UNIQUE, size INTEGER NOT NULL DEFAULT 0, mtime INTEGER NOT NULL DEFAULT 0,
		 body TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', related_files TEXT NOT NULL DEFAULT '[]')`,
		`CREATE TABLE pocs (id INTEGER PRIMARY KEY, doc_id INTEGER, name TEXT NOT NULL,
		 language TEXT NOT NULL DEFAULT 'python', code_path TEXT NOT NULL, code_hash TEXT NOT NULL,
		 status TEXT NOT NULL, validation TEXT NOT NULL DEFAULT '{}', source TEXT NOT NULL DEFAULT 'ai',
		 cve TEXT NOT NULL DEFAULT '', product TEXT NOT NULL DEFAULT '',
		 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, last_run_at TIMESTAMP,
		 run_count INTEGER NOT NULL DEFAULT 0)`,
		`CREATE TABLE generations (id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL, status TEXT NOT NULL,
		 missing TEXT NOT NULL DEFAULT '[]', reason TEXT NOT NULL DEFAULT '', poc_id INTEGER,
		 error TEXT NOT NULL DEFAULT '', created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		 finished_at TIMESTAMP)`,
	}
	for _, stmt := range legacy {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	res, err := raw.Exec(`INSERT INTO docs(source,category,category_code,vendor,vendor_code,title,rel_path,body)
VALUES('writeup','后台管理系统','Z201','银达汇智智慧综合管理平台','S15','legacy',
'Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_legacy.md','body')`)
	if err != nil {
		t.Fatal(err)
	}
	docID, _ := res.LastInsertId()
	if _, err := raw.Exec(`INSERT INTO pocs(doc_id,name,language,code_path,code_hash,status)
VALUES(?1,'legacy','python','abcdef.py','hash','ready')`, docID); err != nil {
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cols := map[string]bool{}
	rows, err := s.db.Query(`PRAGMA table_info(pocs)`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var cid int
		var name, typ string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	rows.Close()
	for _, col := range []string{"category", "category_code", "vendor", "vendor_code", "nd_code"} {
		if !cols[col] {
			t.Fatalf("missing migrated column %q", col)
		}
	}
	var genCols int
	if err := s.db.QueryRow(`SELECT count(*) FROM pragma_table_info('generations') WHERE name='nuclei_poc_id'`).Scan(&genCols); err != nil {
		t.Fatal(err)
	}
	if genCols != 1 {
		t.Fatal("generations.nuclei_poc_id not migrated")
	}
	pocs, err := s.ListPocs(PocFilter{Page: 1, PageSize: 10})
	if err != nil || len(pocs) != 1 {
		t.Fatalf("legacy pocs = %+v, %v", pocs, err)
	}
	if pocs[0].Category != "后台管理系统" || pocs[0].CategoryCode != "Z201" || pocs[0].NDCode != "ND003" {
		t.Fatalf("legacy metadata = %+v", pocs[0])
	}
}

func TestListPocsFilters(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	secondDoc, _ := s.db.Exec(`INSERT INTO docs(source,title,rel_path,body) VALUES('writeup','Other','fixture/other.md','body')`)
	secondID, _ := secondDoc.LastInsertId()
	a, _ := s.CreatePoc(docID, "a", validPocFixture, "ai", "CVE-2022-26134", "Confluence", PocLanguagePython, StaticValidate(validPocFixture))
	n, _ := s.CreatePoc(docID, "n", testNucleiPoc, "ai", "CVE-2022-26134", "Confluence", PocLanguageNuclei, ValidateNucleiYAML(testNucleiPoc))
	b, _ := s.CreatePoc(secondID, "b", validPocFixture, "manual", "CVE-2021-1", "Other", PocLanguagePython, StaticValidate(validPocFixture))
	if _, err := s.UpdatePoc(b.ID, "b", validPocFixture, "disabled", StaticValidate(validPocFixture)); err != nil {
		t.Fatal(err)
	}
	all, err := s.ListPocs(PocFilter{Page: 1, PageSize: 20})
	if err != nil || len(all) != 3 {
		t.Fatalf("all = %+v, %v", all, err)
	}
	byDoc, err := s.ListPocs(PocFilter{DocID: docID, Page: 1, PageSize: 20})
	if err != nil || len(byDoc) != 2 {
		t.Fatalf("by doc = %+v, %v", byDoc, err)
	}
	byDocIDs := map[int64]bool{byDoc[0].ID: true, byDoc[1].ID: true}
	if !byDocIDs[a.ID] || !byDocIDs[n.ID] {
		t.Fatalf("by doc ids = %+v", byDocIDs)
	}
	byLanguage, err := s.ListPocs(PocFilter{Language: PocLanguageNuclei, Page: 1, PageSize: 20})
	if err != nil || len(byLanguage) != 1 || byLanguage[0].ID != n.ID {
		t.Fatalf("by language = %+v, %v", byLanguage, err)
	}
	byCategory, err := s.ListPocs(PocFilter{Category: "后台", Page: 1, PageSize: 20})
	if err != nil || len(byCategory) != 2 {
		t.Fatalf("by category = %+v, %v", byCategory, err)
	}
	byVendor, err := s.ListPocs(PocFilter{Vendor: "银达", Page: 1, PageSize: 20})
	if err != nil || len(byVendor) != 2 {
		t.Fatalf("by vendor = %+v, %v", byVendor, err)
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

func TestDeletePocRemovesFileRunAndGenerationLink(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	p, err := s.CreatePoc(docID, "delete me", validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture))
	if err != nil {
		t.Fatal(err)
	}
	runID, err := s.StartPocRun(p.ID, 0, "http://127.0.0.1/")
	if err != nil {
		t.Fatal(err)
	}
	gen, err := s.CreateGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGeneration(gen.ID, GenEligible, "[]", "", "", &p.ID, nil); err != nil {
		t.Fatal(err)
	}

	if err := s.DeletePoc(p.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetPoc(p.ID); err == nil {
		t.Fatal("deleted poc is still readable")
	}
	if _, err := os.Stat(filepath.Join(s.PocsDir(), p.CodePath)); !os.IsNotExist(err) {
		t.Fatalf("poc file still exists: %v", err)
	}
	var runs int
	if err := s.db.QueryRow(`SELECT count(*) FROM poc_runs WHERE id=?1`, runID).Scan(&runs); err != nil {
		t.Fatal(err)
	}
	if runs != 0 {
		t.Fatalf("poc run not cascaded: %d", runs)
	}
	got, err := s.GetGeneration(gen.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.PocID != nil {
		t.Fatalf("generation poc_id = %d, want NULL", *got.PocID)
	}
	if err := s.DeletePoc(p.ID); err == nil {
		t.Fatal("deleting a missing poc should fail")
	}
}

func TestCountPocsForDoc(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	if n, err := s.CountPocsForDoc(docID); err != nil || n != 0 {
		t.Fatalf("empty count = %d, %v", n, err)
	}
	for _, name := range []string{"a", "b"} {
		if _, err := s.CreatePoc(docID, name, validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture)); err != nil {
			t.Fatal(err)
		}
	}
	if n, err := s.CountPocsForDoc(docID); err != nil || n != 2 {
		t.Fatalf("count = %d, %v", n, err)
	}
}

func TestGetDocIncludesPocCountAndLatestGeneration(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	if _, err := s.CreatePoc(docID, "doc mark", validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture)); err != nil {
		t.Fatal(err)
	}
	gen, err := s.CreateGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGeneration(gen.ID, GenIneligible, `["缺少请求"]`, "信息不足", "", nil, nil); err != nil {
		t.Fatal(err)
	}
	doc, err := s.GetDoc(docID)
	if err != nil {
		t.Fatal(err)
	}
	if doc.PocCount != 1 {
		t.Fatalf("poc_count = %d, want 1", doc.PocCount)
	}
	if doc.LatestGeneration == nil || doc.LatestGeneration.ID != gen.ID || doc.LatestGeneration.Status != GenIneligible {
		t.Fatalf("latest_generation = %+v", doc.LatestGeneration)
	}
}
