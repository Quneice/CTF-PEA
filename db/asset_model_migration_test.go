package db

import (
	"context"
	"path/filepath"
	"testing"
)

// openAssetModelTestDB opens an isolated SQLite database with the production
// pragmas, matching the existing db test helpers.
func openAssetModelTestDB(t *testing.T) *DB {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "asset-model.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestEnsureAssetModelV2_StateTableAndIdempotent(t *testing.T) {
	d := openAssetModelTestDB(t)
	ctx := context.Background()

	var name string
	if err := d.QueryRowContext(ctx,
		`SELECT name FROM sqlite_master WHERE type='table' AND name='asset_model_migration'`,
	).Scan(&name); err != nil {
		t.Fatalf("asset_model_migration table missing after Open: %v", err)
	}

	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("first ensureAssetModelV2: %v", err)
	}
	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("second ensureAssetModelV2 must be idempotent: %v", err)
	}

	phase, err := d.AssetModelPhase(ctx)
	if err != nil {
		t.Fatalf("AssetModelPhase: %v", err)
	}
	if phase != "pending" {
		t.Fatalf("initial phase = %q, want pending", phase)
	}

	if err := d.MarkAssetModelPhase(ctx, "details", 1, 42); err != nil {
		t.Fatalf("MarkAssetModelPhase: %v", err)
	}
	state, err := d.AssetModelState(ctx)
	if err != nil {
		t.Fatalf("AssetModelState: %v", err)
	}
	if state == nil || state.Phase != "details" || state.Batch != 1 || state.LastID != 42 {
		t.Fatalf("state = %+v, want phase=details batch=1 last_id=42", state)
	}

	if err := d.MarkAssetModelPhase(ctx, "status", 2, 100); err != nil {
		t.Fatalf("MarkAssetModelPhase second phase: %v", err)
	}
	phase, err = d.AssetModelPhase(ctx)
	if err != nil {
		t.Fatalf("AssetModelPhase after mark: %v", err)
	}
	if phase != "status" {
		t.Fatalf("latest phase = %q, want status", phase)
	}
}

func TestEnsureAssetModelV2_DetailTablesAndProjectionColumns(t *testing.T) {
	d := openAssetModelTestDB(t)
	ctx := context.Background()

	tables := []string{
		"asset_root_domains",
		"asset_subdomains",
		"asset_ips",
		"asset_services",
		"asset_web_pages",
		"asset_apis",
		"asset_apps",
	}
	for _, table := range tables {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1`, table,
		).Scan(&n); err != nil {
			t.Fatalf("query sqlite_master(%s): %v", table, err)
		}
		if n != 1 {
			t.Fatalf("detail table %s missing", table)
		}
		var pk int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info(?1) WHERE name='asset_id' AND pk=1`, table,
		).Scan(&pk); err != nil {
			t.Fatalf("query pragma_table_info(%s): %v", table, err)
		}
		if pk != 1 {
			t.Fatalf("detail table %s must use asset_id as primary key", table)
		}
	}

	cols := []string{
		"detail_kind",
		"online_status",
		"activity_level",
		"activity_score",
		"primary_category_id",
		"network_position",
		"privilege_count",
		"foothold_count",
		"access_path_count",
	}
	for _, col := range cols {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col,
		).Scan(&n); err != nil {
			t.Fatalf("query assets.%s: %v", col, err)
		}
		if n != 1 {
			t.Fatalf("assets.%s missing", col)
		}
	}

	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("first ensureAssetModelV2 after Open: %v", err)
	}
	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("second ensureAssetModelV2 must be idempotent: %v", err)
	}
}

func TestEnsureAssetModelV2_StatusCategoryDnsTlsTables(t *testing.T) {
	d := openAssetModelTestDB(t)
	ctx := context.Background()

	tables := []string{
		"asset_status",
		"asset_status_events",
		"asset_categories",
		"asset_category_links",
		"asset_tags",
		"asset_tag_links",
		"asset_dns_records",
		"asset_tls_certificates",
		"asset_tls_links",
		"network_zones",
	}
	for _, table := range tables {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1`, table,
		).Scan(&n); err != nil {
			t.Fatalf("query sqlite_master(%s): %v", table, err)
		}
		if n != 1 {
			t.Fatalf("table %s missing", table)
		}
	}

	cols := []struct{ table, name string }{
		{"network_segments", "zone_id"},
		{"task_asset_links", "network_position"},
		{"task_asset_links", "access_path_id"},
		{"task_asset_links", "engagement_state"},
		{"task_asset_links", "first_seen_at"},
		{"task_asset_links", "last_seen_at"},
	}
	for _, c := range cols {
		var n int
		query := "SELECT count(*) FROM pragma_table_info('" + c.table + "') WHERE name=?1"
		if err := d.QueryRowContext(ctx, query, c.name).Scan(&n); err != nil {
			t.Fatalf("query %s.%s: %v", c.table, c.name, err)
		}
		if n != 1 {
			t.Fatalf("%s.%s missing", c.table, c.name)
		}
	}

	var pkCount int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM pragma_table_info('asset_category_links') WHERE pk > 0`,
	).Scan(&pkCount); err != nil {
		t.Fatalf("query asset_category_links pk: %v", err)
	}
	if pkCount != 2 {
		t.Fatalf("asset_category_links must have a composite primary key, got %d pk columns", pkCount)
	}

	var idxCount int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type='index' AND name='uq_asset_dns_current'`,
	).Scan(&idxCount); err != nil {
		t.Fatalf("query uq_asset_dns_current: %v", err)
	}
	if idxCount != 1 {
		t.Fatalf("asset_dns_records current-record unique index missing")
	}

	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("first ensureAssetModelV2 after Open: %v", err)
	}
	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("second ensureAssetModelV2 must be idempotent: %v", err)
	}
}

func TestEnsureAssetModelV2_OpsTablesAndFindingsColumns(t *testing.T) {
	d := openAssetModelTestDB(t)
	ctx := context.Background()

	tables := []string{
		"asset_access_paths",
		"asset_access_path_events",
		"asset_credentials",
		"asset_credential_usages",
		"asset_privileges",
		"asset_footholds",
		"asset_attack_steps",
		"asset_intel_items",
		"asset_relations",
		"asset_change_events",
	}
	for _, table := range tables {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1`, table,
		).Scan(&n); err != nil {
			t.Fatalf("query sqlite_master(%s): %v", table, err)
		}
		if n != 1 {
			t.Fatalf("table %s missing", table)
		}
	}

	for _, col := range []string{"exploit_status", "exploited_at"} {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('findings') WHERE name=?1`, col,
		).Scan(&n); err != nil {
			t.Fatalf("query findings.%s: %v", col, err)
		}
		if n != 1 {
			t.Fatalf("findings.%s missing", col)
		}
	}

	companyCols := []string{
		"org_type", "industry", "website", "address",
		"parent_id", "importance", "aliases", "description",
	}
	for _, col := range companyCols {
		var n int
		if err := d.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('companies') WHERE name=?1`, col,
		).Scan(&n); err != nil {
			t.Fatalf("query companies.%s: %v", col, err)
		}
		if n != 1 {
			t.Fatalf("companies.%s missing", col)
		}
	}

	var secretCol int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM pragma_table_info('asset_credentials') WHERE name='secret_value'`,
	).Scan(&secretCol); err != nil {
		t.Fatalf("query asset_credentials.secret_value: %v", err)
	}
	if secretCol != 1 {
		t.Fatalf("asset_credentials.secret_value missing")
	}

	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("first ensureAssetModelV2 after Open: %v", err)
	}
	if err := ensureAssetModelV2(ctx, d); err != nil {
		t.Fatalf("second ensureAssetModelV2 must be idempotent: %v", err)
	}
}
