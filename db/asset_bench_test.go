package db

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
)

// TestLegacyAssetAPIShape pins the externally visible Asset JSON shape: the
// legacy identity columns stay present while the v2 projections are additive.
func TestLegacyAssetAPIShape(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()

	id, err := store.UpsertIP(UpsertIPReq{
		IP: "10.253.0.1", OS: "linux",
		OpenPorts: []PortService{{Port: 22, Service: "ssh"}},
	})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if err := store.UpsertAssetStatus(AssetStatusInput{AssetID: id, OnlineStatus: "online", ActivityLevel: "high"}); err != nil {
		t.Fatalf("upsert status: %v", err)
	}
	got, err := store.QueryDSL(`ip=="10.253.0.1"`, "", 0, 10, 0)
	if err != nil || len(got) != 1 {
		t.Fatalf("query: %v %d", err, len(got))
	}
	raw, err := json.Marshal(got[0])
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, key := range []string{"id", "type", "ip", "open_ports", "online_status", "detail_kind", "activity_level"} {
		if _, ok := m[key]; !ok {
			t.Fatalf("Asset JSON missing %q: %s", key, raw)
		}
	}
	if m["type"] != "ip" || m["online_status"] != "online" {
		t.Fatalf("shape = %v/%v", m["type"], m["online_status"])
	}
}

// BenchmarkAssetDSL100k measures the list query against a 100k-asset library.
// It seeds directly (bypassing upserts) so setup does not dominate the sample.
func BenchmarkAssetDSL100k(b *testing.B) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(b.TempDir(), "bench.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		b.Fatalf("open: %v", err)
	}
	defer d.Close()
	store := d.Assets()
	ctx := context.Background()

	const total = 100000
	tx, err := d.Begin()
	if err != nil {
		b.Fatalf("begin: %v", err)
	}
	stmt, err := tx.PrepareContext(ctx, `
INSERT INTO assets(type, ip, online_status, activity_level, activity_score, detail_kind, last_seen)
VALUES ('ip', ?1, ?2, ?3, ?4, 'ip', CURRENT_TIMESTAMP)`)
	if err != nil {
		b.Fatalf("prepare: %v", err)
	}
	for i := 0; i < total; i++ {
		online := "offline"
		level := "low"
		if i%3 == 0 {
			online = "online"
			level = "high"
		}
		if _, err := stmt.ExecContext(ctx, fmt.Sprintf("10.%d.%d.%d", i/65536, (i/256)%256, i%256), online, level, float64(i%100)); err != nil {
			b.Fatalf("seed %d: %v", i, err)
		}
	}
	if err := stmt.Close(); err != nil {
		b.Fatalf("close stmt: %v", err)
	}
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit: %v", err)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rows, err := store.QueryDSL(`online_status=="online" AND activity_level=="high"`, "", 0, 50, 0)
		if err != nil {
			b.Fatalf("query: %v", err)
		}
		if len(rows) == 0 {
			b.Fatal("expected matches")
		}
	}
}
