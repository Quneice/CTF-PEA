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
