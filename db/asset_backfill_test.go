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
		"root":   {"asset_root_domains", 101},
		"sub":    {"asset_subdomains", 102},
		"ip":     {"asset_ips", 103},
		"app":    {"asset_apps", 104},
		"page":   {"asset_web_pages", 105},
		"svc":    {"asset_services", 106},
		"api":    {"asset_apis", 107},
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
