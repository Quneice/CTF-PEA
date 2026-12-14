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

// assetStatusCategoryDDL adds the cross-cutting asset state, classification,
// DNS/TLS and network-zone tables. They intentionally use plain INTEGER for
// cross-task references that do not exist yet (task_asset_links.access_path_id)
// so this migration can run before the ops tables task.
var assetStatusCategoryDDL = []string{
	`CREATE TABLE IF NOT EXISTS network_zones (
    id               INTEGER PRIMARY KEY,
    company_id       INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    name             TEXT NOT NULL DEFAULT '',
    zone_type        TEXT NOT NULL DEFAULT 'other',
    network_position TEXT NOT NULL DEFAULT 'unknown',
    env              TEXT NOT NULL DEFAULT 'unknown',
    risk_level       INTEGER NOT NULL DEFAULT 3,
    description      TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_status (
    asset_id            INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    online_status       TEXT NOT NULL DEFAULT 'unknown',
    activity_level      TEXT NOT NULL DEFAULT 'unknown',
    activity_score      REAL NOT NULL DEFAULT 0,
    activity_window_days INTEGER NOT NULL DEFAULT 30,
    check_method        TEXT NOT NULL DEFAULT '',
    response_time_ms    INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_online_at      TIMESTAMP,
    last_offline_at     TIMESTAMP,
    last_checked_at     TIMESTAMP,
    detail              TEXT NOT NULL DEFAULT '{}',
    created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_status_events (
    id         INTEGER PRIMARY KEY,
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL DEFAULT '',
    old_value  TEXT NOT NULL DEFAULT '{}',
    new_value  TEXT NOT NULL DEFAULT '{}',
    source     TEXT NOT NULL DEFAULT '',
    checked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    detail     TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_categories (
    id            INTEGER PRIMARY KEY,
    company_id    INTEGER REFERENCES companies(id) ON DELETE CASCADE,
    parent_id     INTEGER REFERENCES asset_categories(id) ON DELETE SET NULL,
    code          TEXT NOT NULL DEFAULT '',
    name          TEXT NOT NULL DEFAULT '',
    category_type TEXT NOT NULL DEFAULT 'business_system',
    description   TEXT NOT NULL DEFAULT '',
    sort_order    INTEGER NOT NULL DEFAULT 0,
    enabled       INTEGER NOT NULL DEFAULT 1,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_category_links (
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES asset_categories(id) ON DELETE CASCADE,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, category_id)
)`,
	`CREATE TABLE IF NOT EXISTS asset_category_suggestions (
    id          INTEGER PRIMARY KEY,
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES asset_categories(id) ON DELETE CASCADE,
    confidence  REAL NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT 'ai',
    status      TEXT NOT NULL DEFAULT 'pending',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_tags (
    id          INTEGER PRIMARY KEY,
    company_id  INTEGER REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT 'custom',
    color       TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_tag_links (
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    tag_id     INTEGER NOT NULL REFERENCES asset_tags(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, tag_id)
)`,
	`CREATE TABLE IF NOT EXISTS asset_dns_records (
    id                  INTEGER PRIMARY KEY,
    asset_id            INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    record_type         TEXT NOT NULL DEFAULT '',
    value               TEXT NOT NULL DEFAULT '',
    priority            INTEGER NOT NULL DEFAULT 0,
    ttl                 INTEGER NOT NULL DEFAULT 0,
    resolved_ip_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    source              TEXT NOT NULL DEFAULT '',
    is_current          INTEGER NOT NULL DEFAULT 1,
    first_seen          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_tls_certificates (
    id         INTEGER PRIMARY KEY,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    sha256     TEXT NOT NULL DEFAULT '',
    subject    TEXT NOT NULL DEFAULT '',
    issuer     TEXT NOT NULL DEFAULT '',
    serial     TEXT NOT NULL DEFAULT '',
    san        TEXT NOT NULL DEFAULT '[]',
    not_before TIMESTAMP,
    not_after  TIMESTAMP,
    raw        TEXT NOT NULL DEFAULT '{}',
    first_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_tls_links (
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    cert_id    INTEGER NOT NULL REFERENCES asset_tls_certificates(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'served',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, cert_id, role)
)`,
}

var assetStatusCategoryIndexes = []string{
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_network_zones_company_name
     ON network_zones(COALESCE(company_id,0), name) WHERE name <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_status_online ON asset_status(online_status)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_status_checked ON asset_status(last_checked_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_status_events_asset ON asset_status_events(asset_id, checked_at DESC)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_categories_company_code
     ON asset_categories(COALESCE(company_id,0), code) WHERE code <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_categories_parent ON asset_categories(parent_id)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_category_links_category ON asset_category_links(category_id)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_category_suggestions_pending
     ON asset_category_suggestions(asset_id, category_id) WHERE status = 'pending'`,
	`CREATE INDEX IF NOT EXISTS idx_asset_category_suggestions_asset
     ON asset_category_suggestions(asset_id, status)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_company_category_name
     ON asset_tags(COALESCE(company_id,0), category, name) WHERE name <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_tag_links_tag ON asset_tag_links(tag_id)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_dns_current
     ON asset_dns_records(asset_id, record_type, value, priority) WHERE is_current = 1`,
	`CREATE INDEX IF NOT EXISTS idx_asset_dns_asset ON asset_dns_records(asset_id, record_type)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_dns_resolved ON asset_dns_records(resolved_ip_asset_id) WHERE resolved_ip_asset_id IS NOT NULL`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tls_company_sha
     ON asset_tls_certificates(COALESCE(company_id,0), sha256) WHERE sha256 <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_tls_not_after ON asset_tls_certificates(not_after)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_tls_links_cert ON asset_tls_links(cert_id)`,
}

var assetTaskContextColumns = []struct{ name, ddl string }{
	{"network_position", "TEXT NOT NULL DEFAULT 'unknown'"},
	{"access_path_id", "INTEGER NOT NULL DEFAULT 0"},
	{"engagement_state", "TEXT NOT NULL DEFAULT 'discovered'"},
	{"first_seen_at", "TIMESTAMP"},
	{"last_seen_at", "TIMESTAMP"},
}

var assetTaskContextIndexes = []string{
	`CREATE INDEX IF NOT EXISTS idx_task_asset_links_position ON task_asset_links(task_id, network_position)`,
	`CREATE INDEX IF NOT EXISTS idx_network_segments_zone ON network_segments(zone_id)`,
}

// assetOpsDDL creates the credential/access-path/privilege/foothold/attack-step
// and intelligence layers. Order matters: credentials before paths (paths keep
// an optional credential reference), paths/privileges before footholds and
// attack steps. Cross-table references to findings/assets use SET NULL so
// deleting a finding or asset does not erase the operational record.
var assetOpsDDL = []string{
	`CREATE TABLE IF NOT EXISTS asset_credentials (
    id                 INTEGER PRIMARY KEY,
    company_id         INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    first_task_id      INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    credential_type    TEXT NOT NULL DEFAULT 'password',
    account            TEXT NOT NULL DEFAULT '',
    domain             TEXT NOT NULL DEFAULT '',
    secret_value       TEXT NOT NULL DEFAULT '',
    secret_extra       TEXT NOT NULL DEFAULT '{}',
    secret_fingerprint TEXT NOT NULL DEFAULT '',
    storage_mode       TEXT NOT NULL DEFAULT 'plaintext',
    target_asset_id    INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    source             TEXT NOT NULL DEFAULT '',
    source_asset_id    INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    status             TEXT NOT NULL DEFAULT 'unknown',
    first_seen_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_verified_at   TIMESTAMP,
    notes              TEXT NOT NULL DEFAULT '',
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at         TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_access_paths (
    id                      INTEGER PRIMARY KEY,
    company_id              INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id                 INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    parent_path_id          INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    name                    TEXT NOT NULL DEFAULT '',
    path_type               TEXT NOT NULL DEFAULT 'other'
                            CHECK (path_type IN ('vpn','exposed_service','web_shell','reverse_shell','tunnel','proxy','credential_reuse','phishing','supply_chain','physical','other')),
    direction               TEXT NOT NULL DEFAULT 'external_to_internal'
                            CHECK (direction IN ('external_to_internal','internal_to_internal','internal_to_external','other')),
    entry_asset_id          INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    entry_zone_id           INTEGER NOT NULL DEFAULT 0,
    target_asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_zone_id          INTEGER NOT NULL DEFAULT 0,
    source_network_position TEXT NOT NULL DEFAULT 'unknown',
    target_network_position TEXT NOT NULL DEFAULT 'unknown',
    status                  TEXT NOT NULL DEFAULT 'planned'
                            CHECK (status IN ('planned','testing','available','in_use','unstable','failed','expired','closed')),
    availability            TEXT NOT NULL DEFAULT 'unknown'
                            CHECK (availability IN ('available','unavailable','unknown')),
    last_verified_at        TIMESTAMP,
    last_success_at         TIMESTAMP,
    last_failure_at         TIMESTAMP,
    failure_reason          TEXT NOT NULL DEFAULT '',
    success_count           INTEGER NOT NULL DEFAULT 0,
    failure_count           INTEGER NOT NULL DEFAULT 0,
    credential_id           INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    vulnerability_id        INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    pivot_id                INTEGER REFERENCES pivots(id) ON DELETE SET NULL,
    first_used_at           TIMESTAMP,
    last_used_at            TIMESTAMP,
    evidence                TEXT NOT NULL DEFAULT '{}',
    notes                   TEXT NOT NULL DEFAULT '',
    created_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_access_path_events (
    id             INTEGER PRIMARY KEY,
    access_path_id INTEGER NOT NULL REFERENCES asset_access_paths(id) ON DELETE CASCADE,
    task_id        INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    event_type     TEXT NOT NULL DEFAULT '',
    old_value      TEXT NOT NULL DEFAULT '{}',
    new_value      TEXT NOT NULL DEFAULT '{}',
    reason         TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT '',
    changed_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    detail         TEXT NOT NULL DEFAULT '{}',
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_credential_usages (
    id               INTEGER PRIMARY KEY,
    company_id       INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id          INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    credential_id    INTEGER NOT NULL REFERENCES asset_credentials(id) ON DELETE CASCADE,
    asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    service_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    use_method       TEXT NOT NULL DEFAULT 'login',
    result           TEXT NOT NULL DEFAULT 'unknown',
    used_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    notes            TEXT NOT NULL DEFAULT ''
)`,
	`CREATE TABLE IF NOT EXISTS asset_privileges (
    id                            INTEGER PRIMARY KEY,
    company_id                    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id                       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    credential_id                 INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    asset_id                      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_scope                  TEXT NOT NULL DEFAULT 'host',
    domain_name                   TEXT NOT NULL DEFAULT '',
    account                       TEXT NOT NULL DEFAULT '',
    privilege_level               TEXT NOT NULL DEFAULT 'user',
    access_method                 TEXT NOT NULL DEFAULT '',
    obtained_via_finding_id       INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    obtained_via_access_path_id   INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    status                        TEXT NOT NULL DEFAULT 'active',
    obtained_at                   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_verified_at              TIMESTAMP,
    expires_at                    TIMESTAMP,
    evidence                      TEXT NOT NULL DEFAULT '{}',
    notes                         TEXT NOT NULL DEFAULT '',
    created_at                    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_footholds (
    id              INTEGER PRIMARY KEY,
    company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    privilege_id    INTEGER REFERENCES asset_privileges(id) ON DELETE SET NULL,
    asset_id        INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    mechanism       TEXT NOT NULL DEFAULT 'other',
    name            TEXT NOT NULL DEFAULT '',
    location        TEXT NOT NULL DEFAULT '',
    payload_ref     TEXT NOT NULL DEFAULT '',
    payload_sha256  TEXT NOT NULL DEFAULT '',
    details         TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'active',
    installed_at    TIMESTAMP,
    last_checkin_at TIMESTAMP,
    removed_at      TIMESTAMP,
    cleanup_steps   TEXT NOT NULL DEFAULT '',
    evidence        TEXT NOT NULL DEFAULT '{}',
    notes           TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_attack_steps (
    id              INTEGER PRIMARY KEY,
    company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    step_no         INTEGER NOT NULL DEFAULT 0,
    step_type       TEXT NOT NULL DEFAULT 'other'
                    CHECK (step_type IN ('recon','initial_access','cross_domain','lateral_move','privilege_escalation','persistence','collection','cleanup','other')),
    title           TEXT NOT NULL DEFAULT '',
    description     TEXT NOT NULL DEFAULT '',
    source_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    finding_id      INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    access_path_id  INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    credential_id   INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    privilege_id    INTEGER REFERENCES asset_privileges(id) ON DELETE SET NULL,
    foothold_id     INTEGER REFERENCES asset_footholds(id) ON DELETE SET NULL,
    occurred_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    evidence        TEXT NOT NULL DEFAULT '{}',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_intel_items (
    id                INTEGER PRIMARY KEY,
    company_id        INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id           INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    intel_type        TEXT NOT NULL DEFAULT 'other',
    title             TEXT NOT NULL DEFAULT '',
    value             TEXT NOT NULL DEFAULT '',
    normalized_value  TEXT NOT NULL DEFAULT '',
    attributes        TEXT NOT NULL DEFAULT '{}',
    source            TEXT NOT NULL DEFAULT '',
    source_url        TEXT NOT NULL DEFAULT '',
    confidence        REAL NOT NULL DEFAULT 1,
    sensitivity       TEXT NOT NULL DEFAULT 'medium',
    related_asset_id  INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    status            TEXT NOT NULL DEFAULT 'new',
    collected_at      TIMESTAMP,
    sources           TEXT NOT NULL DEFAULT '[]',
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS intel_ingested_jobs (
    job_id      TEXT PRIMARY KEY,
    ingested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	// 旧版 record_asset_intel 允许自由文本类型；升级后归一到固定分类，保证筛选一致。
	`UPDATE asset_intel_items SET intel_type='phone' WHERE lower(intel_type) IN ('phone_number','mobile','telephone')`,
	`UPDATE asset_intel_items SET intel_type='email' WHERE lower(intel_type) IN ('mail')`,
	`UPDATE asset_intel_items SET intel_type='company' WHERE lower(intel_type) IN ('company_info','organization','org')`,
	`UPDATE asset_intel_items SET intel_type='person' WHERE lower(intel_type) IN ('person_name','name')`,
	`UPDATE asset_intel_items SET intel_type='account' WHERE lower(intel_type) IN ('account_info','username')`,
	`UPDATE asset_intel_items SET intel_type='user_record' WHERE lower(intel_type) IN ('user_records','user_data','users')`,
	`UPDATE asset_intel_items SET intel_type='api_key' WHERE lower(intel_type) IN ('apikey','api-key')`,
	`UPDATE asset_intel_items SET intel_type='cloud_key' WHERE lower(intel_type) IN ('accesskey','cloudkey','oss_key','osskey')`,
	`UPDATE asset_intel_items SET intel_type='id_card' WHERE lower(intel_type) IN ('idcard','id_number')`,
	`UPDATE asset_intel_items SET intel_type='bank_card' WHERE lower(intel_type) IN ('bankcard')`,
	`UPDATE asset_intel_items SET intel_type='db_uri' WHERE lower(intel_type) IN ('database','dburl','connection')`,
	`UPDATE asset_intel_items SET intel_type='sensitive_data' WHERE lower(intel_type) IN ('sensitive')`,
	`CREATE TABLE IF NOT EXISTS asset_relations (
    id            INTEGER PRIMARY KEY,
    company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    src_asset_id  INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    dst_asset_id  INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL DEFAULT '',
    confidence    REAL NOT NULL DEFAULT 1,
    source        TEXT NOT NULL DEFAULT '',
    metadata      TEXT NOT NULL DEFAULT '{}',
    is_current    INTEGER NOT NULL DEFAULT 1,
    first_seen    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
	`CREATE TABLE IF NOT EXISTS asset_change_events (
    id          INTEGER PRIMARY KEY,
    company_id  INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    change_type TEXT NOT NULL DEFAULT '',
    field_name  TEXT NOT NULL DEFAULT '',
    old_value   TEXT NOT NULL DEFAULT '',
    new_value   TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '',
    occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
}

var assetOpsIndexes = []string{
	`CREATE INDEX IF NOT EXISTS idx_asset_credentials_company_account ON asset_credentials(company_id, account)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credentials_first_task ON asset_credentials(first_task_id) WHERE first_task_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credentials_fingerprint ON asset_credentials(company_id, secret_fingerprint) WHERE secret_fingerprint <> ''`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credentials_target ON asset_credentials(target_asset_id) WHERE target_asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_paths_task_status ON asset_access_paths(task_id, status)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_paths_target ON asset_access_paths(target_asset_id) WHERE target_asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_paths_entry ON asset_access_paths(entry_asset_id) WHERE entry_asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_paths_parent ON asset_access_paths(parent_path_id) WHERE parent_path_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_path_events_path ON asset_access_path_events(access_path_id, changed_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_access_path_events_task ON asset_access_path_events(task_id, changed_at DESC) WHERE task_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_cred ON asset_credential_usages(credential_id, used_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_task ON asset_credential_usages(task_id, used_at DESC) WHERE task_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_asset ON asset_credential_usages(asset_id) WHERE asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_privileges_task_status ON asset_privileges(task_id, status)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_privileges_asset ON asset_privileges(asset_id) WHERE asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_privileges_credential ON asset_privileges(credential_id) WHERE credential_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_footholds_task_status ON asset_footholds(task_id, status)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_footholds_asset ON asset_footholds(asset_id) WHERE asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_footholds_mechanism ON asset_footholds(mechanism)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_task_time ON asset_attack_steps(task_id, occurred_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_task_no ON asset_attack_steps(task_id, step_no)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_target ON asset_attack_steps(target_asset_id) WHERE target_asset_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_intel_company_type ON asset_intel_items(company_id, intel_type)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_intel_task ON asset_intel_items(task_id) WHERE task_id IS NOT NULL`,
	`CREATE INDEX IF NOT EXISTS idx_asset_intel_value ON asset_intel_items(company_id, normalized_value) WHERE normalized_value <> ''`,
	`CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_relations_current
     ON asset_relations(COALESCE(company_id,0), src_asset_id, dst_asset_id, relation_type)
     WHERE is_current = 1`,
	`CREATE INDEX IF NOT EXISTS idx_asset_relations_src ON asset_relations(src_asset_id)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_relations_dst ON asset_relations(dst_asset_id)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_change_events_company_time ON asset_change_events(company_id, occurred_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_asset_change_events_asset_time ON asset_change_events(asset_id, occurred_at DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_findings_exploit_status ON findings(exploit_status)`,
}

var assetOpsFindingColumns = []struct{ name, ddl string }{
	{"exploit_status", "TEXT NOT NULL DEFAULT 'not_tested'"},
	{"exploited_at", "TIMESTAMP"},
}

var assetOpsCompanyColumns = []struct{ name, ddl string }{
	{"org_type", "TEXT NOT NULL DEFAULT ''"},
	{"industry", "TEXT NOT NULL DEFAULT ''"},
	{"website", "TEXT NOT NULL DEFAULT ''"},
	{"address", "TEXT NOT NULL DEFAULT ''"},
	{"parent_id", "INTEGER REFERENCES companies(id) ON DELETE SET NULL"},
	{"importance", "INTEGER NOT NULL DEFAULT 3"},
	{"aliases", "TEXT NOT NULL DEFAULT '[]'"},
	{"description", "TEXT NOT NULL DEFAULT ''"},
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
	for _, ddl := range assetStatusCategoryDDL {
		if _, err := e.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("create asset status/category table: %w", err)
		}
	}
	for _, col := range assetTaskContextColumns {
		if err := ensureAssetModelColumn(ctx, e, "task_asset_links", col.name, col.ddl); err != nil {
			return err
		}
	}
	if err := ensureAssetModelColumn(ctx, e, "network_segments", "zone_id", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	for _, idx := range assetStatusCategoryIndexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset status/category index: %w", err)
		}
	}
	for _, idx := range assetTaskContextIndexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset task-context index: %w", err)
		}
	}
	for _, ddl := range assetOpsDDL {
		if _, err := e.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("create asset ops table: %w", err)
		}
	}
	for _, col := range assetOpsFindingColumns {
		if err := ensureAssetModelColumn(ctx, e, "findings", col.name, col.ddl); err != nil {
			return err
		}
	}
	for _, col := range assetOpsCompanyColumns {
		if err := ensureAssetModelColumn(ctx, e, "companies", col.name, col.ddl); err != nil {
			return err
		}
	}
	for _, idx := range assetOpsIndexes {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset ops index: %w", err)
		}
	}
	// Search view: the legacy DTO shape stays available for a future DSL switch
	// and for external readers, without dropping the transitional JSON columns
	// that AI/import code still writes.
	if _, err := e.ExecContext(ctx, `CREATE VIEW IF NOT EXISTS v_asset_search AS SELECT * FROM assets`); err != nil {
		return fmt.Errorf("create v_asset_search: %w", err)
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
