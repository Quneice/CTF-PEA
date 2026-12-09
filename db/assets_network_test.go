package db

import (
	"context"
	"path/filepath"
	"testing"
)

// openNetworkTestDB opens an isolated SQLite database with the production pragmas.
func openNetworkTestDB(t *testing.T) *DB {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "network.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestAssetNetworkColumnsAndTables(t *testing.T) {
	d := openNetworkTestDB(t)

	for _, col := range []string{"segment_id", "via_pivot_id"} {
		var n int
		if err := d.QueryRow(`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col).Scan(&n); err != nil {
			t.Fatalf("pragma_table_info(%s): %v", col, err)
		}
		if n != 1 {
			t.Fatalf("assets.%s missing", col)
		}
	}

	for _, table := range []string{"network_segments", "pivots", "host_access", "network_paths"} {
		var name string
		if err := d.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name=?1`, table).Scan(&name); err != nil {
			t.Fatalf("table %s missing: %v", table, err)
		}
	}
}

func TestEnsureAssetNetworkColumnsIdempotent(t *testing.T) {
	d := openNetworkTestDB(t)
	ctx := context.Background()
	if err := ensureAssetNetworkColumns(ctx, d); err != nil {
		t.Fatalf("first ensure: %v", err)
	}
	if err := ensureAssetNetworkColumns(ctx, d); err != nil {
		t.Fatalf("second ensure: %v", err)
	}
}

func TestAssetSelectIncludesNetworkColumns(t *testing.T) {
	d := openNetworkTestDB(t)
	task, err := d.CreateTask("network select", "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	var segmentID int64
	if err := d.QueryRow(`INSERT INTO network_segments(cidr,label,layer,confidence) VALUES ('10.0.0.0/24','办公网','internal','observed') RETURNING id`).Scan(&segmentID); err != nil {
		t.Fatalf("insert segment: %v", err)
	}
	var pivotID int64
	if err := d.QueryRow(`INSERT INTO pivots(task_id,kind,status) VALUES (?1,'socks5','active') RETURNING id`, task.ID).Scan(&pivotID); err != nil {
		t.Fatalf("insert pivot: %v", err)
	}
	assetID, err := d.Assets().UpsertIP(UpsertIPReq{IP: "10.0.0.5", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	if _, err := d.Exec(`UPDATE assets SET segment_id=?1, via_pivot_id=?2 WHERE id=?3`, segmentID, pivotID, assetID); err != nil {
		t.Fatalf("link network: %v", err)
	}
	assets, err := d.Assets().GetByIDs([]int64{assetID})
	if err != nil {
		t.Fatalf("get by ids: %v", err)
	}
	if len(assets) != 1 || assets[0].SegmentID == nil || *assets[0].SegmentID != segmentID {
		t.Fatalf("segment_id = %+v, want %d", assets, segmentID)
	}
	if assets[0].ViaPivotID == nil || *assets[0].ViaPivotID != pivotID {
		t.Fatalf("via_pivot_id = %+v, want %d", assets, pivotID)
	}
}
