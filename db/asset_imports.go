package db

import (
	"context"
	"fmt"
	"strings"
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

// =====================================================================
// 导入批次 store
// =====================================================================

// ImportBatch is one row of asset_import_batches.
type ImportBatch struct {
	ID           int64  `json:"id"`
	BatchKey     string `json:"batch_key"`
	Name         string `json:"name"`
	SourceType   string `json:"source_type"`
	Engine       string `json:"engine,omitempty"`
	Query        string `json:"query,omitempty"`
	FileName     string `json:"file_name,omitempty"`
	TotalFetched int64  `json:"total_fetched"`
	Imported     int64  `json:"imported"`
	Updated      int64  `json:"updated"`
	Failed       int64  `json:"failed"`
	CreatedAt    string `json:"created_at"`
}

// CreateImportBatch registers a running import.
func (s *AssetStore) CreateImportBatch(b ImportBatch) (int64, error) {
	if b.BatchKey == "" || b.Name == "" {
		return 0, fmt.Errorf("batch_key and name are required")
	}
	var engineVal, queryVal, fileVal any
	if b.Engine != "" {
		engineVal = b.Engine
	}
	if b.Query != "" {
		queryVal = b.Query
	}
	if b.FileName != "" {
		fileVal = b.FileName
	}
	res, err := s.db.Exec(`
INSERT INTO asset_import_batches(batch_key, name, source_type, engine, query, file_name)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
		b.BatchKey, b.Name, b.SourceType, engineVal, queryVal, fileVal)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// FinishImportBatch records the final counters of a batch.
func (s *AssetStore) FinishImportBatch(batchKey string, total, imported, updated, failed int64) error {
	_, err := s.db.Exec(`
UPDATE asset_import_batches SET total_fetched=?2, imported=?3, updated=?4, failed=?5
WHERE batch_key=?1`, batchKey, total, imported, updated, failed)
	return err
}

// GetImportBatch returns one batch by key, or sql.ErrNoRows when missing.
func (s *AssetStore) GetImportBatch(batchKey string) (*ImportBatch, error) {
	b := &ImportBatch{}
	err := s.db.QueryRow(`
SELECT id, batch_key, name, source_type, COALESCE(engine,''), COALESCE(query,''), COALESCE(file_name,''),
       total_fetched, imported, updated, failed, CAST(created_at AS TEXT)
FROM asset_import_batches WHERE batch_key = ?1`, batchKey).Scan(
		&b.ID, &b.BatchKey, &b.Name, &b.SourceType, &b.Engine, &b.Query,
		&b.FileName, &b.TotalFetched, &b.Imported, &b.Updated, &b.Failed, &b.CreatedAt)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// AddImportBatchCounters 累加批次计数(文件导入 10 万条时前端分块提交,
// 各分块并入同一批次;未知批次报错,不静默成功)。
func (s *AssetStore) AddImportBatchCounters(batchKey string, total, imported, updated, failed int64) error {
	res, err := s.db.Exec(`
UPDATE asset_import_batches SET
    total_fetched = total_fetched + ?2,
    imported      = imported + ?3,
    updated       = updated + ?4,
    failed        = failed + ?5
WHERE batch_key = ?1`, batchKey, total, imported, updated, failed)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("未知导入批次: %s", batchKey)
	}
	return nil
}

// ListImportBatches returns recent batches, newest first.
func (s *AssetStore) ListImportBatches(limit int) ([]*ImportBatch, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`
SELECT id, batch_key, name, source_type, COALESCE(engine,''), COALESCE(query,''), COALESCE(file_name,''),
       total_fetched, imported, updated, failed, CAST(created_at AS TEXT)
FROM asset_import_batches ORDER BY id DESC LIMIT ?1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*ImportBatch
	for rows.Next() {
		b := &ImportBatch{}
		if err := rows.Scan(&b.ID, &b.BatchKey, &b.Name, &b.SourceType, &b.Engine, &b.Query,
			&b.FileName, &b.TotalFetched, &b.Imported, &b.Updated, &b.Failed, &b.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// RollbackImportBatch deletes the assets CREATED by a batch and still untouched
// since: the four guards require the row to carry the batch as creator, to not
// have been re-touched by a later batch (batch_id == created_by_batch), to not
// be claimed by any task (task_ids empty), and to carry no human annotation.
// Rows failing any guard survive and are counted in skipped.
func (s *AssetStore) RollbackImportBatch(batchKey string) (deleted, skipped int64, err error) {
	if batchKey == "" {
		return 0, 0, fmt.Errorf("batch_key is required")
	}
	if err := s.db.QueryRow(`SELECT count(*) FROM assets WHERE created_by_batch=?1`, batchKey).Scan(&skipped); err != nil {
		return 0, 0, err
	}
	res, err := s.db.Exec(`
DELETE FROM assets
WHERE created_by_batch = ?1
  AND batch_id = created_by_batch
  AND task_ids = '[]'
  AND note = '' AND tags = '[]' AND importance = '' AND asset_status = ''`, batchKey)
	if err != nil {
		return 0, 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, 0, err
	}
	deleted = n
	skipped -= n
	return deleted, skipped, nil
}

// existingQueryChunk 是 Existing* 分块查询的键数上限:SQLite 变量数默认上限
// 32766(老构建 999),900 双双留足余量;10 万级预览的"库内已存在"标记靠它存活。
const existingQueryChunk = 900

// chunkStrings 把键集按 n 一组切分。
func chunkStrings(s []string, n int) [][]string {
	out := make([][]string, 0, (len(s)+n-1)/n)
	for len(s) > 0 {
		c := s
		if len(c) > n {
			c = c[:n]
		}
		out = append(out, c)
		s = s[len(c):]
	}
	return out
}

// existingIN 分块执行 `SELECT col FROM assets WHERE <col> IN (…)` 型查询,
// 聚合命中键。selectPrefix 是完整 SELECT 头(含 FROM),wherePrefix 以
// "… AND col IN (" 结尾,右括号由本函数补齐。
func (s *AssetStore) existingIN(selectPrefix, wherePrefix string, keys []string) (map[string]bool, error) {
	out := map[string]bool{}
	for _, chunk := range chunkStrings(keys, existingQueryChunk) {
		ph := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		rows, err := s.db.Query(selectPrefix+wherePrefix+ph+`)`, stringSliceToAny(chunk)...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				rows.Close()
				return nil, err
			}
			out[k] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

func stringSliceToAny(s []string) []any {
	args := make([]any, len(s))
	for i, v := range s {
		args[i] = v
	}
	return args
}

// ExistingURLs returns which of the given normalized urls already exist as
// HTTP service assets (preexisting markers for import previews).
func (s *AssetStore) ExistingURLs(urls []string) (map[string]bool, error) {
	if len(urls) == 0 {
		return map[string]bool{}, nil
	}
	return s.existingIN(`SELECT url FROM assets `,
		`WHERE type='service' AND service_type='http' AND url IN (`, urls)
}

// ExistingServiceKeys reports which (domain, ip, port, service_name) tuples
// already exist as non-HTTP service assets; a tuple matches when every provided
// member equals the stored one and the missing members store the empty string
// (normalized by COALESCE the same way the unique index does). 10 万级键集走
// 行值 IN 分块(每查询 225 元组 = 900 绑定参数),替代曾用的逐键单查询。
func (s *AssetStore) ExistingServiceKeys(keys [][4]string) (map[[4]string]bool, error) {
	out := map[[4]string]bool{}
	if len(keys) == 0 {
		return out, nil
	}
	const tuplesPerQuery = existingQueryChunk / 4 // 每元组 4 个绑定参数
	for start := 0; start < len(keys); start += tuplesPerQuery {
		end := start + tuplesPerQuery
		if end > len(keys) {
			end = len(keys)
		}
		var ph strings.Builder
		args := make([]any, 0, (end-start)*4)
		for i, k := range keys[start:end] {
			if i > 0 {
				ph.WriteByte(',')
			}
			ph.WriteString("(?,?,?,?)")
			args = append(args, k[2], k[3], k[0], k[1])
		}
		rows, err := s.db.Query(`
SELECT COALESCE(domain,''), COALESCE(ip,''), port, service_name
FROM assets
WHERE type='service' AND service_type='other'
  AND (port, service_name, COALESCE(domain,''), COALESCE(ip,''))
  IN (VALUES `+ph.String()+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var d, i, n string
			var p int
			if err := rows.Scan(&d, &i, &p, &n); err != nil {
				rows.Close()
				return nil, err
			}
			out[[4]string{d, i, fmt.Sprint(p), n}] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

// ExistingDomains reports which domains already exist as subdomain or
// root_domain assets (preview "already in library" markers).
func (s *AssetStore) ExistingDomains(domains []string) (map[string]bool, error) {
	if len(domains) == 0 {
		return map[string]bool{}, nil
	}
	return s.existingIN(`SELECT domain FROM assets `,
		`WHERE type IN ('subdomain','root_domain') AND domain IN (`, domains)
}

// ExistingIPs reports which IPs already exist as ip assets.
func (s *AssetStore) ExistingIPs(ips []string) (map[string]bool, error) {
	if len(ips) == 0 {
		return map[string]bool{}, nil
	}
	return s.existingIN(`SELECT ip FROM assets `,
		`WHERE type='ip' AND ip IN (`, ips)
}
