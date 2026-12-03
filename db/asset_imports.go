package db

import (
	"context"
	"fmt"
)

// =====================================================================
// 资产导入批次与资产增强列迁移
// 见 docs/superpowers/specs/2026-12-03-asset-enrichment-import-design.md
// =====================================================================

// assetImportColumnDDL 是 assets 表为搜索引擎导入/人工标注/来源追踪新增的列。
// 老库经 ensureAssetImportColumns 补齐;新库由 schema.sql 直接建出。
var assetImportColumnDDL = []struct{ name, ddl string }{
	{"os", "TEXT"},
	{"country", "TEXT"},
	{"city", "TEXT"},
	{"asn", "TEXT"},
	{"org", "TEXT"},
	{"banner", "TEXT"},
	{"note", "TEXT NOT NULL DEFAULT ''"},
	{"tags", "TEXT NOT NULL DEFAULT '[]'"},
	{"importance", "TEXT NOT NULL DEFAULT ''"},
	{"asset_status", "TEXT NOT NULL DEFAULT ''"},
	{"source_type", "TEXT NOT NULL DEFAULT ''"},
	{"source_detail", "TEXT NOT NULL DEFAULT '{}'"},
	{"batch_id", "TEXT NOT NULL DEFAULT ''"},
	{"created_by_batch", "TEXT NOT NULL DEFAULT ''"},
}

// ensureAssetImportColumns adds the enrichment/import columns and indexes to
// databases created before they existed. SQLite has no ADD COLUMN IF NOT
// EXISTS, so each column is checked with pragma_table_info first. The indexes
// live here (not in schema.sql) for the same reason finding-quality's dedup
// index does: an old table lacks the columns when the schema script runs, and
// conditional indexes on missing columns would fail the whole startup.
func ensureAssetImportColumns(ctx context.Context, e schemaQueryExecer) error {
	for _, col := range assetImportColumnDDL {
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
	indexes := []string{
		`CREATE INDEX IF NOT EXISTS idx_assets_country ON assets(country) WHERE country IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_assets_asn ON assets(asn) WHERE asn IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_assets_batch ON assets(created_by_batch) WHERE created_by_batch != ''`,
		`CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(asset_status) WHERE asset_status != ''`,
	}
	for _, idx := range indexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset import index: %w", err)
		}
	}
	// 批次表在 schema.sql 里 CREATE IF NOT EXISTS;老库路径兜底再建一次。
	batchTable := `CREATE TABLE IF NOT EXISTS asset_import_batches (
    id            INTEGER PRIMARY KEY,
    batch_key     TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    source_type   TEXT NOT NULL,
    engine        TEXT,
    query         TEXT,
    file_name     TEXT,
    total_fetched INTEGER NOT NULL DEFAULT 0,
    imported      INTEGER NOT NULL DEFAULT 0,
    updated       INTEGER NOT NULL DEFAULT 0,
    failed        INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`
	if _, err := e.ExecContext(ctx, batchTable); err != nil {
		return fmt.Errorf("create asset_import_batches: %w", err)
	}
	return nil
}

// assetImportSelectCols 是 assets 新列在宽 SELECT 里的读取形态(与
// assets.go 的 assetSelectCols 拼接使用;scanAssets 按同序扫描)。
const assetImportSelectCols = `
       COALESCE(os,''), COALESCE(country,''), COALESCE(city,''), COALESCE(asn,''), COALESCE(org,''),
       COALESCE(banner,''), COALESCE(note,''), COALESCE(CAST(tags AS TEXT),'[]'),
       COALESCE(importance,''), COALESCE(asset_status,''),
       COALESCE(source_type,''), COALESCE(CAST(source_detail AS TEXT),'{}'),
       COALESCE(batch_id,''), COALESCE(created_by_batch,'')`
