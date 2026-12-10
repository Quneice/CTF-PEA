package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// AssetModelMigrationState is one row of the asset model v2 migration ledger.
// Each phase gets its own row so a resumed startup can continue from the last
// committed batch without replaying earlier phases.
type AssetModelMigrationState struct {
	Phase     string `json:"phase"`
	Batch     int    `json:"batch"`
	LastID    int64  `json:"last_id"`
	StartedAt string `json:"started_at"`
	UpdatedAt string `json:"updated_at"`
}

const assetModelMigrationPending = "pending"

// assetDetailDDL creates the seven normalized type detail tables. Each table
// shares the identity of its assets row via asset_id (PK/FK). Forward references
// to tables introduced in later migration tasks are deliberately omitted here
// (asset_ips.zone_id and asset_services.cert_id stay plain INTEGER until those
// tables exist) so this step can run on every old database in any order.
var assetDetailDDL = []string{
	`CREATE TABLE IF NOT EXISTS asset_root_domains (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    domain           TEXT NOT NULL DEFAULT '',
    tld              TEXT NOT NULL DEFAULT '',
    icp              TEXT NOT NULL DEFAULT '',
    registrar        TEXT NOT NULL DEFAULT '',
    registrant       TEXT NOT NULL DEFAULT '',
    whois_created_at TIMESTAMP,
    whois_updated_at TIMESTAMP,
    expires_at       TIMESTAMP,
    name_servers     TEXT NOT NULL DEFAULT '[]',
    status           TEXT NOT NULL DEFAULT '',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_subdomains (
    asset_id             INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    root_domain_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    fqdn                 TEXT NOT NULL DEFAULT '',
    display_name         TEXT NOT NULL DEFAULT '',
    is_wildcard          INTEGER NOT NULL DEFAULT 0,
    is_cdn               INTEGER NOT NULL DEFAULT 0,
    cdn_provider         TEXT NOT NULL DEFAULT '',
    status               TEXT NOT NULL DEFAULT '',
    lifecycle_status     TEXT NOT NULL DEFAULT 'active',
    http_alive           INTEGER,
    last_resolved_at     TIMESTAMP,
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_ips (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    ip               TEXT NOT NULL DEFAULT '',
    version          INTEGER NOT NULL DEFAULT 4,
    segment_id       INTEGER REFERENCES network_segments(id) ON DELETE SET NULL,
    zone_id          INTEGER NOT NULL DEFAULT 0,
    c_segment        TEXT NOT NULL DEFAULT '',
    reverse_dns      TEXT NOT NULL DEFAULT '',
    asn              TEXT NOT NULL DEFAULT '',
    asn_org          TEXT NOT NULL DEFAULT '',
    isp              TEXT NOT NULL DEFAULT '',
    country          TEXT NOT NULL DEFAULT '',
    province         TEXT NOT NULL DEFAULT '',
    city             TEXT NOT NULL DEFAULT '',
    is_public        INTEGER,
    is_cdn           INTEGER NOT NULL DEFAULT 0,
    cdn_provider     TEXT NOT NULL DEFAULT '',
    is_cloud         INTEGER NOT NULL DEFAULT 0,
    cloud_provider   TEXT NOT NULL DEFAULT '',
    os               TEXT NOT NULL DEFAULT '',
    banner           TEXT NOT NULL DEFAULT '',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_services (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    ip_asset_id      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    port             INTEGER NOT NULL DEFAULT 0,
    protocol         TEXT NOT NULL DEFAULT 'tcp',
    state            TEXT NOT NULL DEFAULT 'open',
    service_type     TEXT NOT NULL DEFAULT 'other',
    service_name     TEXT NOT NULL DEFAULT '',
    product          TEXT NOT NULL DEFAULT '',
    version          TEXT NOT NULL DEFAULT '',
    banner           TEXT NOT NULL DEFAULT '',
    tls              INTEGER NOT NULL DEFAULT 0,
    cert_id          INTEGER NOT NULL DEFAULT 0,
    cpe              TEXT NOT NULL DEFAULT '',
    os_hint          TEXT NOT NULL DEFAULT '',
    fingerprints     TEXT NOT NULL DEFAULT '{}',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    last_scanned_at  TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_web_pages (
    asset_id          INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    service_asset_id  INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    url               TEXT NOT NULL DEFAULT '',
    url_hash          TEXT NOT NULL DEFAULT '',
    scheme            TEXT NOT NULL DEFAULT '',
    host              TEXT NOT NULL DEFAULT '',
    port              INTEGER NOT NULL DEFAULT 0,
    path              TEXT NOT NULL DEFAULT '',
    query             TEXT NOT NULL DEFAULT '',
    status_code       INTEGER,
    content_type      TEXT NOT NULL DEFAULT '',
    title             TEXT NOT NULL DEFAULT '',
    content_length    INTEGER,
    body_hash         TEXT NOT NULL DEFAULT '',
    response_time_ms  INTEGER,
    favicon_mmh3      TEXT NOT NULL DEFAULT '',
    screenshot_ref    TEXT NOT NULL DEFAULT '',
    technologies      TEXT NOT NULL DEFAULT '[]',
    headers           TEXT NOT NULL DEFAULT '{}',
    is_login          INTEGER NOT NULL DEFAULT 0,
    has_form          INTEGER NOT NULL DEFAULT 0,
    lifecycle_status  TEXT NOT NULL DEFAULT 'active',
    last_status_at    TIMESTAMP,
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_apis (
    asset_id              INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    service_asset_id      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    page_asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    method                TEXT NOT NULL DEFAULT '',
    scheme                TEXT NOT NULL DEFAULT '',
    host                  TEXT NOT NULL DEFAULT '',
    port                  INTEGER NOT NULL DEFAULT 0,
    url                   TEXT NOT NULL DEFAULT '',
    path_template         TEXT NOT NULL DEFAULT '',
    path_sample           TEXT NOT NULL DEFAULT '',
    request_content_type  TEXT NOT NULL DEFAULT '',
    response_content_type TEXT NOT NULL DEFAULT '',
    status_code           INTEGER,
    content_length        INTEGER,
    auth_required         INTEGER,
    auth_type             TEXT NOT NULL DEFAULT '',
    params                TEXT NOT NULL DEFAULT '[]',
    request_schema        TEXT NOT NULL DEFAULT '',
    response_schema       TEXT NOT NULL DEFAULT '',
    examples              TEXT NOT NULL DEFAULT '{}',
    doc_url               TEXT NOT NULL DEFAULT '',
    lifecycle_status      TEXT NOT NULL DEFAULT 'active',
    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_apps (
    asset_id    INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    bundle_id   TEXT NOT NULL DEFAULT '',
    app_name    TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    app_icp     TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
}

var assetDetailIndexes = []string{
	`CREATE INDEX IF NOT EXISTS idx_asset_root_domains_domain ON asset_root_domains(domain)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_subdomains_root ON asset_subdomains(root_domain_asset_id)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_ips_ip ON asset_ips(ip)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_ips_segment ON asset_ips(segment_id) WHERE segment_id IS NOT NULL AND segment_id <> 0`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_services_endpoint
     ON asset_services(ip_asset_id, port, protocol)
     WHERE ip_asset_id IS NOT NULL AND port > 0`,
	`CREATE INDEX IF NOT EXISTS idx_asset_services_name ON asset_services(service_name)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_web_pages_hash ON asset_web_pages(url_hash) WHERE url_hash <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_web_pages_host ON asset_web_pages(host)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_apis_endpoint
     ON asset_apis(host, port, method, path_template)
     WHERE path_template <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_apis_host ON asset_apis(host)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_apps_name ON asset_apps(app_name)`,
}

var assetProjectionColumns = []struct{ name, ddl string }{
	{"detail_kind", "TEXT NOT NULL DEFAULT ''"},
	{"online_status", "TEXT NOT NULL DEFAULT 'unknown'"},
	{"activity_level", "TEXT NOT NULL DEFAULT 'unknown'"},
	{"activity_score", "REAL NOT NULL DEFAULT 0"},
	{"primary_category_id", "INTEGER NOT NULL DEFAULT 0"},
	{"network_position", "TEXT NOT NULL DEFAULT 'unknown'"},
	{"privilege_count", "INTEGER NOT NULL DEFAULT 0"},
	{"foothold_count", "INTEGER NOT NULL DEFAULT 0"},
	{"access_path_count", "INTEGER NOT NULL DEFAULT 0"},
}

var assetProjectionIndexes = []string{
	`CREATE INDEX IF NOT EXISTS idx_assets_detail_kind ON assets(detail_kind) WHERE detail_kind <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_assets_online_status ON assets(online_status)`,
	`CREATE INDEX IF NOT EXISTS idx_assets_network_position ON assets(network_position)`,
}

// ensureAssetModelV2 creates the migration ledger, the normalized detail tables
// and the assets hot-query projection columns. It is safe to run on every start
// and on both fresh and legacy databases.
func ensureAssetModelV2(ctx context.Context, e schemaQueryExecer) error {
	if _, err := e.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS asset_model_migration (
    phase      TEXT PRIMARY KEY,
    batch      INTEGER NOT NULL DEFAULT 0,
    last_id    INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`); err != nil {
		return fmt.Errorf("create asset_model_migration: %w", err)
	}
	for _, ddl := range assetDetailDDL {
		if _, err := e.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("create asset detail table: %w", err)
		}
	}
	for _, col := range assetProjectionColumns {
		if err := ensureAssetModelColumn(ctx, e, "assets", col.name, col.ddl); err != nil {
			return err
		}
	}
	for _, idx := range assetDetailIndexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset detail index: %w", err)
		}
	}
	for _, idx := range assetProjectionIndexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset projection index: %w", err)
		}
	}
	return nil
}

func ensureAssetModelColumn(ctx context.Context, e schemaQueryExecer, table, name, ddl string) error {
	var n int
	query := fmt.Sprintf("SELECT count(*) FROM pragma_table_info('%s') WHERE name=?1", table)
	if err := e.QueryRowContext(ctx, query, name).Scan(&n); err != nil {
		return fmt.Errorf("check %s.%s: %w", table, name, err)
	}
	if n > 0 {
		return nil
	}
	if _, err := e.ExecContext(ctx, "ALTER TABLE "+table+" ADD COLUMN "+name+" "+ddl); err != nil {
		return fmt.Errorf("add %s.%s: %w", table, name, err)
	}
	return nil
}

// AssetModelState returns the latest migration phase row. An empty ledger means
// the migration has not started; callers see "pending" rather than an error.
func (d *DB) AssetModelState(ctx context.Context) (*AssetModelMigrationState, error) {
	var s AssetModelMigrationState
	err := d.QueryRowContext(ctx, `
SELECT phase, batch, last_id, started_at, updated_at
FROM asset_model_migration
ORDER BY updated_at DESC, rowid DESC
LIMIT 1`).Scan(&s.Phase, &s.Batch, &s.LastID, &s.StartedAt, &s.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return &AssetModelMigrationState{Phase: assetModelMigrationPending}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read asset model migration state: %w", err)
	}
	return &s, nil
}

// AssetModelPhase returns just the latest phase name.
func (d *DB) AssetModelPhase(ctx context.Context) (string, error) {
	s, err := d.AssetModelState(ctx)
	if err != nil {
		return "", err
	}
	return s.Phase, nil
}

// MarkAssetModelPhase records a completed batch for a phase. Re-running the
// same phase updates its cursor in place; a new phase inserts a new row.
func (d *DB) MarkAssetModelPhase(ctx context.Context, phase string, batch int, lastID int64) error {
	if phase == "" {
		return fmt.Errorf("asset model phase is required")
	}
	if batch < 0 || lastID < 0 {
		return fmt.Errorf("asset model cursor must be non-negative (batch=%d last_id=%d)", batch, lastID)
	}
	if _, err := d.ExecContext(ctx, `
INSERT INTO asset_model_migration(phase, batch, last_id)
VALUES (?1, ?2, ?3)
ON CONFLICT(phase) DO UPDATE SET
    batch = EXCLUDED.batch,
    last_id = EXCLUDED.last_id,
    updated_at = CURRENT_TIMESTAMP`,
		phase, batch, lastID,
	); err != nil {
		return fmt.Errorf("mark asset model phase %q: %w", phase, err)
	}
	return nil
}
