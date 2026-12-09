package db

import (
	"context"
	"fmt"
)

// =====================================================================
// 内网资产模型:网络分段 / 跳板 / 主机访问 / 可达路径
// 见 docs/superpowers/specs/2026-12-09-phase-agents-and-internal-network-design.md §5
// =====================================================================

// NetworkStore operates on the network_segments / pivots / host_access /
// network_paths tables. It shares the DB handle with the AssetStore it was
// derived from, so network writes and asset writes see the same transaction
// when the caller is inside AssetStore.RunInTx.
type NetworkStore struct {
	db *DB
}

// Network returns a network-model store bound to the same DB.
func (s *AssetStore) Network() *NetworkStore { return &NetworkStore{db: s.db} }

// assetNetworkColumnDDL is added to databases created before the network model
// existed. Both new and old databases go through this path so the columns and
// their foreign keys stay identical regardless of how the DB was created.
var assetNetworkColumnDDL = []struct{ name, ddl string }{
	{"segment_id", "INTEGER REFERENCES network_segments(id) ON DELETE SET NULL"},
	{"via_pivot_id", "INTEGER REFERENCES pivots(id) ON DELETE SET NULL"},
}

// ensureAssetNetworkColumns adds assets.segment_id / assets.via_pivot_id and
// their indexes. SQLite has no ADD COLUMN IF NOT EXISTS, so each column is
// checked with pragma_table_info first. The referenced tables are created by
// schema.sql before this runs.
func ensureAssetNetworkColumns(ctx context.Context, e schemaQueryExecer) error {
	for _, col := range assetNetworkColumnDDL {
		var n int
		if err := e.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col.name).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := e.ExecContext(ctx, "ALTER TABLE assets ADD COLUMN "+col.name+" "+col.ddl); err != nil {
				return fmt.Errorf("add assets.%s: %w", col.name, err)
			}
		}
	}
	for _, idx := range []string{
		`CREATE INDEX IF NOT EXISTS idx_assets_segment ON assets(segment_id) WHERE segment_id IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_assets_via_pivot ON assets(via_pivot_id) WHERE via_pivot_id IS NOT NULL`,
	} {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset network index: %w", err)
		}
	}
	return nil
}
