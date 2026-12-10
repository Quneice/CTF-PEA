package db

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

// openOldSchemaAssetDB seeds the pre-enrichment schema from db/testdata and
// opens it through the production migration path.
func openOldSchemaAssetDB(t *testing.T) *DB {
	t.Helper()
	oldSchema, err := os.ReadFile("testdata/old_schema.sql")
	if err != nil {
		t.Fatalf("read old schema: %v", err)
	}
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "old-assets.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	if _, err := raw.Exec(string(oldSchema)); err != nil {
		_ = raw.Close()
		t.Fatalf("seed old schema: %v", err)
	}
	if _, err := raw.Exec(`
INSERT INTO assets(id,type,domain,root_domain,ip,port,icp,record_type,record_value,bundle_id,app_name,url,service_type,service_name,status_code,page_title,method,technologies,auth,params,task_ids)
VALUES
 (101,'root_domain','example.com','example.com',NULL,NULL,'ICP123',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'[]','[]','[]','[]'),
 (102,'subdomain','www.example.com','example.com',NULL,NULL,NULL,'A','["1.2.3.4"]',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'[]','[]','[]','[]'),
 (103,'ip',NULL,NULL,'1.2.3.4',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'[]','[]','[]','[]'),
 (104,'app',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'com.demo','DemoApp',NULL,NULL,NULL,NULL,NULL,NULL,'[]','[]','[]','[]'),
 (105,'service','www.example.com','example.com',NULL,443,NULL,NULL,NULL,NULL,NULL,'https://www.example.com/','http',NULL,200,'Home',NULL,'["Nginx"]','[]','[]','[]'),
 (106,'service',NULL,NULL,'1.2.3.4',22,NULL,NULL,NULL,NULL,NULL,NULL,'other','ssh',NULL,NULL,NULL,'[]','[]','[]','[]'),
 (107,'endpoint','www.example.com','example.com',NULL,443,NULL,NULL,NULL,NULL,NULL,'https://www.example.com/api/login',NULL,NULL,NULL,NULL,'POST','[]','[]','[{"location":"body","name":"user"}]','[]')
`); err != nil {
		_ = raw.Close()
		t.Fatalf("seed old assets: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw sqlite: %v", err)
	}

	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("Open migrated old db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestBackfillDetails_PreservesIDsAndIsIdempotent(t *testing.T) {
	d := openOldSchemaAssetDB(t)
	ctx := context.Background()

	first, err := d.BackfillAssetModelV2(ctx, 2)
	if err != nil {
		t.Fatalf("first backfill: %v", err)
	}
	if first.Phase != "details" {
		t.Fatalf("phase = %q, want details", first.Phase)
	}
	if first.Processed != 7 || first.Inserted != 7 || first.Failed != 0 {
		t.Fatalf("first report = %+v, want processed=7 inserted=7 failed=0", first)
	}
	if first.LastID != 107 {
		t.Fatalf("first LastID = %d, want 107", first.LastID)
	}

	counts := map[string]int{
		"asset_root_domains": 1,
		"asset_subdomains":   1,
		"asset_ips":          1,
		"asset_apps":         1,
		"asset_services":     1,
		"asset_web_pages":    1,
		"asset_apis":         1,
	}
	for table, want := range counts {
		var got int
		if err := d.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&got); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if got != want {
			t.Fatalf("%s rows = %d, want %d", table, got, want)
		}
	}

	ids := map[string]struct {
		table string
		id    int64
	}{
		"root": {"asset_root_domains", 101},
		"sub":  {"asset_subdomains", 102},
		"ip":   {"asset_ips", 103},
		"app":  {"asset_apps", 104},
		"page": {"asset_web_pages", 105},
		"svc":  {"asset_services", 106},
		"api":  {"asset_apis", 107},
	}
	for name, want := range ids {
		var got int64
		if err := d.QueryRowContext(ctx, "SELECT asset_id FROM "+want.table).Scan(&got); err != nil {
			t.Fatalf("%s asset_id: %v", name, err)
		}
		if got != want.id {
			t.Fatalf("%s asset_id = %d, want %d", name, got, want.id)
		}
	}

	kinds := map[int64]string{
		101: "root_domain",
		102: "subdomain",
		103: "ip",
		104: "app",
		105: "web_page",
		106: "service",
		107: "api",
	}
	for id, want := range kinds {
		var got string
		if err := d.QueryRowContext(ctx, `SELECT detail_kind FROM assets WHERE id=?1`, id).Scan(&got); err != nil {
			t.Fatalf("detail_kind for %d: %v", id, err)
		}
		if got != want {
			t.Fatalf("asset %d detail_kind = %q, want %q", id, got, want)
		}
	}

	second, err := d.BackfillAssetModelV2(ctx, 2)
	if err != nil {
		t.Fatalf("second backfill: %v", err)
	}
	if second.Processed != 0 || second.Inserted != 0 || second.Failed != 0 {
		t.Fatalf("second report = %+v, want processed=0 inserted=0 failed=0", second)
	}
}

func openOldSchemaServiceDB(t *testing.T) *DB {
	t.Helper()
	oldSchema, err := os.ReadFile("testdata/old_schema.sql")
	if err != nil {
		t.Fatalf("read old schema: %v", err)
	}
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "old-services.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	if _, err := raw.Exec(string(oldSchema)); err != nil {
		_ = raw.Close()
		t.Fatalf("seed old schema: %v", err)
	}
	if _, err := raw.Exec(`
INSERT INTO assets(id,type,domain,root_domain,ip,port,url,service_type,service_name,status_code,page_title,method,open_ports,task_ids,technologies,auth,params)
VALUES
 (201,'ip',NULL,NULL,'10.0.0.5',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'[{"port":22,"service":"ssh"},{"port":443,"service":"https"}]','[]','[]','[]','[]'),
 (202,'service','app.example.com','example.com','10.0.0.5',443,'https://app.example.com/','http',NULL,200,'App',NULL,'[]','[]','["Nginx"]','[]','[]'),
 (203,'endpoint','app.example.com','example.com','10.0.0.5',443,'https://app.example.com/api/login',NULL,NULL,NULL,NULL,'POST','[]','[]','[]','[]','[{"name":"user","location":"body"}]')
`); err != nil {
		_ = raw.Close()
		t.Fatalf("seed service assets: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw sqlite: %v", err)
	}
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("Open migrated old db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func TestBackfillServicesFromOpenPorts(t *testing.T) {
	d := openOldSchemaServiceDB(t)
	ctx := context.Background()

	task, err := d.CreateTask("service-link", "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := d.Exec(`INSERT OR IGNORE INTO task_asset_links(task_id, asset_id, source, source_summary)
VALUES (?1, 201, 'test', 'seed')`, task.ID); err != nil {
		t.Fatalf("seed task link: %v", err)
	}
	if _, err := d.Exec(`UPDATE assets SET task_ids=json_array(?1) WHERE id=201`, task.ID); err != nil {
		t.Fatalf("seed task_ids: %v", err)
	}

	if _, err := d.BackfillAssetModelV2(ctx, 10); err != nil {
		t.Fatalf("detail backfill: %v", err)
	}
	first, err := d.BackfillAssetServices(ctx, 10)
	if err != nil {
		t.Fatalf("service backfill: %v", err)
	}
	if first.Phase != "services" {
		t.Fatalf("phase = %q, want services", first.Phase)
	}
	if first.Created != 2 {
		t.Fatalf("service assets created = %d, want 2", first.Created)
	}

	var svc443 int64
	if err := d.QueryRowContext(ctx, `
SELECT id FROM assets
WHERE type='service' AND service_type='other' AND ip='10.0.0.5' AND port=443
LIMIT 1`).Scan(&svc443); err != nil {
		t.Fatalf("find service 443: %v", err)
	}
	var svc22 int64
	if err := d.QueryRowContext(ctx, `
SELECT id FROM assets
WHERE type='service' AND service_type='other' AND ip='10.0.0.5' AND port=22
LIMIT 1`).Scan(&svc22); err != nil {
		t.Fatalf("find service 22: %v", err)
	}
	if svc22 == svc443 || svc22 <= 0 || svc443 <= 0 {
		t.Fatalf("service ids = %d/%d, want two distinct positive ids", svc22, svc443)
	}

	var inheritedLinks int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM task_asset_links WHERE task_id=?1 AND asset_id=?2`,
		task.ID, svc443).Scan(&inheritedLinks); err != nil {
		t.Fatalf("count inherited task links: %v", err)
	}
	if inheritedLinks != 1 {
		t.Fatalf("service 443 inherited task links = %d, want 1", inheritedLinks)
	}

	var pageService int64
	if err := d.QueryRowContext(ctx,
		`SELECT COALESCE(service_asset_id,0) FROM asset_web_pages WHERE asset_id=202`).Scan(&pageService); err != nil {
		t.Fatalf("page service link: %v", err)
	}
	if pageService != svc443 {
		t.Fatalf("page service_asset_id = %d, want %d", pageService, svc443)
	}

	var apiService, apiPage int64
	if err := d.QueryRowContext(ctx,
		`SELECT COALESCE(service_asset_id,0), COALESCE(page_asset_id,0) FROM asset_apis WHERE asset_id=203`).Scan(&apiService, &apiPage); err != nil {
		t.Fatalf("api links: %v", err)
	}
	if apiService != svc443 {
		t.Fatalf("api service_asset_id = %d, want %d", apiService, svc443)
	}
	if apiPage != 202 {
		t.Fatalf("api page_asset_id = %d, want 202", apiPage)
	}

	var detailCount int
	if err := d.QueryRowContext(ctx, `SELECT count(*) FROM asset_services`).Scan(&detailCount); err != nil {
		t.Fatalf("count asset_services: %v", err)
	}
	if detailCount != 2 {
		t.Fatalf("asset_services rows = %d, want 2", detailCount)
	}

	second, err := d.BackfillAssetServices(ctx, 10)
	if err != nil {
		t.Fatalf("second service backfill: %v", err)
	}
	if second.Created != 0 {
		t.Fatalf("second service backfill created = %d, want 0", second.Created)
	}
}

func TestEnsureServiceAssetForEndpointNilTaskIDsUsesEmptyJSON(t *testing.T) {
	d := openOldSchemaServiceDB(t)

	id, err := d.Assets().EnsureServiceAssetForEndpoint(201, 8080, "tcp", "http-alt", nil)
	if err != nil {
		t.Fatalf("EnsureServiceAssetForEndpoint: %v", err)
	}
	if id <= 0 {
		t.Fatalf("service asset id = %d, want positive", id)
	}
	var taskIDs string
	if err := d.QueryRow(`SELECT CAST(task_ids AS TEXT) FROM assets WHERE id=?1`, id).Scan(&taskIDs); err != nil {
		t.Fatalf("read task_ids: %v", err)
	}
	if taskIDs != "[]" {
		t.Fatalf("task_ids = %q, want []", taskIDs)
	}
	var detail int
	if err := d.QueryRow(`SELECT count(*) FROM asset_services WHERE asset_id=?1 AND port=8080`, id).Scan(&detail); err != nil {
		t.Fatalf("read service detail: %v", err)
	}
	if detail != 1 {
		t.Fatalf("service detail rows = %d, want 1", detail)
	}
}

func openOldSchemaMetadataDB(t *testing.T) *DB {
	t.Helper()
	oldSchema, err := os.ReadFile("testdata/old_schema.sql")
	if err != nil {
		t.Fatalf("read old schema: %v", err)
	}
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "old-metadata.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	if _, err := raw.Exec(string(oldSchema)); err != nil {
		_ = raw.Close()
		t.Fatalf("seed old schema: %v", err)
	}
	if _, err := raw.Exec(`
INSERT INTO assets(id,type,domain,root_domain,record_type,record_value,category,extra,task_ids,technologies,auth,params,open_ports)
VALUES (301,'subdomain','sub.example.com','example.com','A','["1.2.3.4"]','社交','{}','[]','[]','[]','[]','[]')
`); err != nil {
		_ = raw.Close()
		t.Fatalf("seed metadata asset: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw sqlite: %v", err)
	}
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("Open migrated old db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if _, err := d.Exec(`
UPDATE assets
SET asset_status='alive',
    tags='["web","edge"]',
    extra='{"probe":{"status":"alive","method":"dns","latency_ms":12,"at":"2026-12-10T00:00:00Z"}}'
WHERE id=301`); err != nil {
		t.Fatalf("seed metadata columns: %v", err)
	}
	return d
}

func TestBackfillStatusCategoryDns(t *testing.T) {
	d := openOldSchemaMetadataDB(t)
	ctx := context.Background()

	first, err := d.BackfillAssetMetadata(ctx, 10)
	if err != nil {
		t.Fatalf("metadata backfill: %v", err)
	}
	if first.Phase != "metadata" {
		t.Fatalf("phase = %q, want metadata", first.Phase)
	}
	if first.StatusInserted != 1 {
		t.Fatalf("status inserted = %d, want 1", first.StatusInserted)
	}
	if first.DNSInserted != 1 {
		t.Fatalf("dns inserted = %d, want 1", first.DNSInserted)
	}

	var online string
	if err := d.QueryRowContext(ctx,
		`SELECT online_status FROM asset_status WHERE asset_id=301`).Scan(&online); err != nil {
		t.Fatalf("read asset_status: %v", err)
	}
	if online != "online" {
		t.Fatalf("online_status = %q, want online", online)
	}
	var projection string
	if err := d.QueryRowContext(ctx,
		`SELECT online_status FROM assets WHERE id=301`).Scan(&projection); err != nil {
		t.Fatalf("read assets projection: %v", err)
	}
	if projection != "online" {
		t.Fatalf("assets.online_status = %q, want online", projection)
	}

	var events int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM asset_status_events WHERE asset_id=301`).Scan(&events); err != nil {
		t.Fatalf("count status events: %v", err)
	}
	if events != 1 {
		t.Fatalf("status events = %d, want 1", events)
	}

	var dnsValue, dnsType string
	var isCurrent int
	if err := d.QueryRowContext(ctx,
		`SELECT value, record_type, is_current FROM asset_dns_records WHERE asset_id=301`).Scan(&dnsValue, &dnsType, &isCurrent); err != nil {
		t.Fatalf("read dns record: %v", err)
	}
	if dnsValue != "1.2.3.4" || dnsType != "A" || isCurrent != 1 {
		t.Fatalf("dns = %q/%q current=%d, want 1.2.3.4/A/1", dnsValue, dnsType, isCurrent)
	}

	var categoryLinks int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM asset_category_links WHERE asset_id=301`).Scan(&categoryLinks); err != nil {
		t.Fatalf("count category links: %v", err)
	}
	if categoryLinks != 1 {
		t.Fatalf("category links = %d, want 1", categoryLinks)
	}
	var tagLinks int
	if err := d.QueryRowContext(ctx,
		`SELECT count(*) FROM asset_tag_links WHERE asset_id=301`).Scan(&tagLinks); err != nil {
		t.Fatalf("count tag links: %v", err)
	}
	if tagLinks != 2 {
		t.Fatalf("tag links = %d, want 2", tagLinks)
	}

	second, err := d.BackfillAssetMetadata(ctx, 10)
	if err != nil {
		t.Fatalf("second metadata backfill: %v", err)
	}
	if second.StatusInserted != 0 || second.DNSInserted != 0 ||
		second.CategoryLinks != 0 || second.TagLinks != 0 {
		t.Fatalf("second report = %+v, want no new rows", second)
	}
}

func openOldSchemaOpsDB(t *testing.T) (*DB, int64) {
	t.Helper()
	oldSchema, err := os.ReadFile("testdata/old_schema.sql")
	if err != nil {
		t.Fatalf("read old schema: %v", err)
	}
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "old-ops.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open raw sqlite: %v", err)
	}
	if _, err := raw.Exec(string(oldSchema)); err != nil {
		_ = raw.Close()
		t.Fatalf("seed old schema: %v", err)
	}
	if _, err := raw.Exec(`
INSERT INTO assets(id,type,ip,auth,task_ids,technologies,params,open_ports,record_value,bound_domains)
VALUES (401,'ip','10.0.0.9','[{"type":"basic","username":"admin","password":"secret"}]','[]','[]','[]','[]','[]','[]')
`); err != nil {
		_ = raw.Close()
		t.Fatalf("seed ops asset: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw sqlite: %v", err)
	}
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("Open migrated old db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	task, err := d.CreateTask("ops", "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := d.Exec(`
INSERT INTO host_access(task_id, asset_id, kind, privilege, username, credential_ref, status, evidence)
VALUES (?1, 401, 'ssh', 'admin', 'root', 'ref-1', 'active', 'whoami')`, task.ID); err != nil {
		t.Fatalf("seed host_access: %v", err)
	}
	if _, err := d.Exec(`
INSERT INTO pivots(task_id, entry_asset_id, kind, listen_host, listen_port, proxy_url, target_cidr, status, evidence)
VALUES (?1, 401, 'socks5', '127.0.0.1', 1080, 'socks5://127.0.0.1:1080', '10.0.0.0/24', 'active', 'pivot test')`, task.ID); err != nil {
		t.Fatalf("seed pivot: %v", err)
	}
	if _, err := d.Exec(`
INSERT INTO network_paths(task_id, src_kind, src_id, dst_kind, dst_id, rel, evidence)
VALUES (?1, 'asset', 401, 'segment', 0, 'reaches', 'topology only')`, task.ID); err != nil {
		t.Fatalf("seed network path: %v", err)
	}
	if _, err := d.Exec(`
INSERT INTO task_intelligence(task_id, kind, title, content, evidence, confidence, status, asset_ids, worker, fingerprint)
VALUES
 (?1, 'credential', 'admin', 'admin:secret2', 'login test', 'observed', 'unverified', '[401]', 'test', 'fp-cred-test'),
 (?1, 'lead', 'VPN线索', '发现VPN入口', 'http response', 'observed', 'new', '[401]', 'test', 'fp-lead-test'),
 (?1, 'sensitive_data', '员工手机号', '13800000000', 'profile page', 'inferred', 'new', '[401]', 'test', 'fp-sensitive-test')`,
		task.ID); err != nil {
		t.Fatalf("seed intelligence: %v", err)
	}
	return d, task.ID
}

func TestBackfillOpsObjects(t *testing.T) {
	d, _ := openOldSchemaOpsDB(t)
	ctx := context.Background()

	first, err := d.BackfillAssetOps(ctx, 10)
	if err != nil {
		t.Fatalf("ops backfill: %v", err)
	}
	if first.Credentials != 2 {
		t.Fatalf("credentials = %d, want 2", first.Credentials)
	}
	if first.Privileges != 1 {
		t.Fatalf("privileges = %d, want 1", first.Privileges)
	}
	if first.AccessPaths != 1 {
		t.Fatalf("access paths = %d, want 1", first.AccessPaths)
	}
	if first.Intel != 2 {
		t.Fatalf("intel = %d, want 2", first.Intel)
	}

	var level, status string
	if err := d.QueryRowContext(ctx,
		`SELECT privilege_level, status FROM asset_privileges LIMIT 1`).Scan(&level, &status); err != nil {
		t.Fatalf("read privilege: %v", err)
	}
	if level != "admin" || status != "active" {
		t.Fatalf("privilege = %s/%s, want admin/active", level, status)
	}

	var pathType, pathStatus string
	var pivotID int64
	if err := d.QueryRowContext(ctx,
		`SELECT path_type, status, pivot_id FROM asset_access_paths LIMIT 1`).Scan(&pathType, &pathStatus, &pivotID); err != nil {
		t.Fatalf("read access path: %v", err)
	}
	if pathType != "proxy" || pathStatus != "available" || pivotID <= 0 {
		t.Fatalf("access path = %s/%s/pivot=%d, want proxy/available/positive", pathType, pathStatus, pivotID)
	}

	var relations int
	if err := d.QueryRowContext(ctx, `SELECT count(*) FROM asset_relations`).Scan(&relations); err != nil {
		t.Fatalf("count relations: %v", err)
	}
	if relations != 0 {
		t.Fatalf("network_paths must not be converted to asset_relations, got %d", relations)
	}

	second, err := d.BackfillAssetOps(ctx, 10)
	if err != nil {
		t.Fatalf("second ops backfill: %v", err)
	}
	if second.Credentials != 0 || second.Privileges != 0 || second.AccessPaths != 0 || second.Intel != 0 {
		t.Fatalf("second report = %+v, want no new rows", second)
	}
}

func TestBackfillResumesPerPhaseCursor(t *testing.T) {
	d := openOldSchemaAssetDB(t)
	ctx := context.Background()
	if r, err := d.BackfillAssetModelV2(ctx, 2); err != nil || r.Processed == 0 {
		t.Fatalf("details seed: %+v %v", r, err)
	}
	if _, err := d.BackfillAssetMetadata(ctx, 2); err != nil {
		t.Fatalf("metadata: %v", err)
	}
	again, err := d.BackfillAssetModelV2(ctx, 2)
	if err != nil {
		t.Fatalf("details resume: %v", err)
	}
	if again.Processed != 0 {
		t.Fatalf("details resumed from newest phase and reprocessed %d assets", again.Processed)
	}
	if _, err := d.BackfillAssetServices(ctx, 2); err != nil {
		t.Fatalf("services: %v", err)
	}
	againSvc, err := d.BackfillAssetServices(ctx, 2)
	if err != nil {
		t.Fatalf("services resume: %v", err)
	}
	if againSvc.Processed != 0 {
		t.Fatalf("services reprocessed %d assets", againSvc.Processed)
	}
}

func TestBackfillMetadataSetsNetworkPositionAndPrimaryCategory(t *testing.T) {
	d, store, _ := testSetup(t)
	defer d.Close()
	ctx := context.Background()

	ipID, err := store.UpsertIP(UpsertIPReq{IP: "10.255.0.9"})
	if err != nil {
		t.Fatalf("upsert ip: %v", err)
	}
	var segID int64
	if err := d.QueryRow(`
INSERT INTO network_segments(cidr, label, layer) VALUES ('10.255.0.0/24', 'lab', 'internal') RETURNING id`).Scan(&segID); err != nil {
		t.Fatalf("insert segment: %v", err)
	}
	if _, err := d.Exec(`UPDATE assets SET segment_id=?1 WHERE id=?2`, segID, ipID); err != nil {
		t.Fatalf("attach segment: %v", err)
	}
	appID, err := store.UpsertApp(UpsertAppReq{Name: "Legacy OA", Category: "OA"})
	if err != nil {
		t.Fatalf("upsert app: %v", err)
	}
	if _, err := d.BackfillAssetMetadata(ctx, 10); err != nil {
		t.Fatalf("metadata backfill: %v", err)
	}
	var position string
	if err := d.QueryRow(`SELECT network_position FROM assets WHERE id=?1`, ipID).Scan(&position); err != nil {
		t.Fatalf("load position: %v", err)
	}
	if position != "internal" {
		t.Fatalf("network_position = %q, want internal", position)
	}
	var primary int64
	if err := d.QueryRow(`SELECT primary_category_id FROM assets WHERE id=?1`, appID).Scan(&primary); err != nil {
		t.Fatalf("load primary category: %v", err)
	}
	if primary == 0 {
		t.Fatalf("primary_category_id not backfilled")
	}
}
