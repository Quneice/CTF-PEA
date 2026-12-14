// Package nday owns the local Nday knowledge index and the project's generated
// POC library. The original library is read-only; only nday.db and generated
// POC files live under the app data directory.
package nday

import (
	"database/sql"
	_ "embed"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schemaSQL string

// Store is the nday.db handle. It is safe for concurrent use through database/sql;
// index builds are serialized by the caller (server) rather than by this type.
type Store struct {
	db      *sql.DB
	dir     string
	pocsDir string
}

// Open creates/opens nday.db (WAL) and applies the idempotent schema.
func Open(path string) (*Store, error) {
	if path == "" {
		return nil, fmt.Errorf("nday: empty database path")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("nday: resolve path: %w", err)
	}
	dir := filepath.Dir(abs)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("nday: create dir: %w", err)
	}
	dsn := "file:" + filepath.ToSlash(abs) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("nday: open: %w", err)
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(4)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("nday: ping: %w", err)
	}
	if _, err := db.Exec(schemaSQL); err != nil {
		db.Close()
		return nil, fmt.Errorf("nday: apply schema: %w", err)
	}
	if err := migrateNdaySchema(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("nday: migrate schema: %w", err)
	}
	pocsDir := filepath.Join(dir, "pocs")
	if err := os.MkdirAll(pocsDir, 0o755); err != nil {
		db.Close()
		return nil, fmt.Errorf("nday: create pocs dir: %w", err)
	}
	return &Store{db: db, dir: dir, pocsDir: pocsDir}, nil
}

// Close closes the database.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// PocsDir is the directory holding generated/manual POC source files.
func (s *Store) PocsDir() string {
	if s == nil {
		return ""
	}
	return s.pocsDir
}

// migrateNdaySchema adds classification columns to databases created by older
// versions and backfills metadata for existing POCs. The original POC files are
// not moved.
func migrateNdaySchema(db *sql.DB) error {
	columns := []struct{ table, name, def string }{
		{"pocs", "category", "TEXT NOT NULL DEFAULT ''"},
		{"pocs", "category_code", "TEXT NOT NULL DEFAULT ''"},
		{"pocs", "vendor", "TEXT NOT NULL DEFAULT ''"},
		{"pocs", "vendor_code", "TEXT NOT NULL DEFAULT ''"},
		{"pocs", "nd_code", "TEXT NOT NULL DEFAULT ''"},
		{"generations", "nuclei_poc_id", "INTEGER"},
	}
	for _, col := range columns {
		ok, err := hasColumn(db, col.table, col.name)
		if err != nil {
			return err
		}
		if ok {
			continue
		}
		if _, err := db.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", col.table, col.name, col.def)); err != nil {
			return fmt.Errorf("add %s.%s: %w", col.table, col.name, err)
		}
	}
	if _, err := db.Exec(`UPDATE pocs SET
 category=COALESCE((SELECT category FROM docs WHERE docs.id=pocs.doc_id),category),
 category_code=COALESCE((SELECT category_code FROM docs WHERE docs.id=pocs.doc_id),category_code),
 vendor=COALESCE((SELECT vendor FROM docs WHERE docs.id=pocs.doc_id),vendor),
 vendor_code=COALESCE((SELECT vendor_code FROM docs WHERE docs.id=pocs.doc_id),vendor_code)
WHERE doc_id IS NOT NULL AND category='' AND category_code='' AND vendor='' AND vendor_code=''`); err != nil {
		return fmt.Errorf("backfill poc classification: %w", err)
	}

	type pending struct {
		pocID int64
		docID int64
		rel   string
	}
	var rows []pending
	res, err := db.Query(`SELECT p.id,d.id,d.rel_path FROM pocs p JOIN docs d ON d.id=p.doc_id WHERE p.nd_code=''`)
	if err != nil {
		return fmt.Errorf("list poc nd backfill: %w", err)
	}
	for res.Next() {
		var p pending
		if err := res.Scan(&p.pocID, &p.docID, &p.rel); err != nil {
			res.Close()
			return err
		}
		rows = append(rows, p)
	}
	if err := res.Err(); err != nil {
		res.Close()
		return err
	}
	res.Close()
	for _, p := range rows {
		nd := docNDCode(&Doc{ID: p.docID, RelPath: p.rel})
		if _, err := db.Exec(`UPDATE pocs SET nd_code=?1 WHERE id=?2`, nd, p.pocID); err != nil {
			return fmt.Errorf("backfill poc nd_code: %w", err)
		}
	}
	return nil
}

func hasColumn(db *sql.DB, table, column string) (bool, error) {
	rows, err := db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, typ string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}
