package main

import (
	"database/sql"
	"testing"
	_ "modernc.org/sqlite"
)

func TestNumberedPlaceholders(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil { t.Fatal(err) }
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE t(a TEXT, b TEXT)`); err != nil { t.Fatal(err) }
	if _, err := db.Exec(`INSERT INTO t VALUES (?1, ?1 || '-x')`, "v"); err != nil {
		t.Fatalf("insert with reused ?1: %v", err)
	}
	var a, b string
	if err := db.QueryRow(`SELECT a, b FROM t WHERE ?1 = a`, "v").Scan(&a, &b); err != nil { t.Fatal(err) }
	if a != "v" || b != "v-x" { t.Fatalf("got %q %q", a, b) }
	// 混序编号
	var x string
	if err := db.QueryRow(`SELECT ?2 || ?1`, "A", "B").Scan(&x); err != nil { t.Fatal(err) }
	if x != "BA" { t.Fatalf("out-of-order numbered: %q", x) }
}
