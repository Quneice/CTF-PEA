package nday

import (
	"path/filepath"
	"testing"
)

func TestOpenCreatesSchemaAndFTSSearch(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nday.db")
	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	for _, table := range []string{"docs", "pocs", "poc_runs", "generations", "nday_meta"} {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1`, table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("missing table %q", table)
		}
	}

	if _, err := s.db.Exec(`INSERT INTO docs(source,title,body,rel_path)
VALUES('writeup','Confluence RCE','Atlassian Confluence remote code execution','x.md')`); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := s.db.QueryRow(`SELECT rowid FROM docs_fts WHERE docs_fts MATCH 'confluence'`).Scan(&id); err != nil {
		t.Fatalf("fts search: %v", err)
	}
	if id == 0 {
		t.Fatal("fts search returned rowid 0")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen must preserve data and the FTS index.
	s2, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer s2.Close()
	var count int
	if err := s2.db.QueryRow(`SELECT count(*) FROM docs`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("docs after reopen = %d, want 1", count)
	}
	if err := s2.db.QueryRow(`SELECT rowid FROM docs_fts WHERE docs_fts MATCH 'remote'`).Scan(&id); err != nil {
		t.Fatalf("fts after reopen: %v", err)
	}
}

func TestOpenUsesSQLitePragmas(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "nday.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var mode string
	if err := s.db.QueryRow(`PRAGMA journal_mode`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != "wal" {
		t.Fatalf("journal_mode = %q, want wal", mode)
	}
	var fk int
	if err := s.db.QueryRow(`PRAGMA foreign_keys`).Scan(&fk); err != nil {
		t.Fatal(err)
	}
	if fk != 1 {
		t.Fatalf("foreign_keys = %d, want 1", fk)
	}
}
