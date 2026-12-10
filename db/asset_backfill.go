package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// AssetBackfillReport summarizes one BackfillAssetModelV2 run.
type AssetBackfillReport struct {
	Phase     string `json:"phase"`
	Processed int    `json:"processed"`
	Inserted  int    `json:"inserted"`
	Skipped   int    `json:"skipped"`
	Failed    int    `json:"failed"`
	LastID    int64  `json:"last_id"`
}

// BackfillAssetModelV2 backfills the seven normalized detail tables from the
// legacy wide assets table. It is resumable: each batch commits its cursor to
// asset_model_migration, and a second run continues after the last id. Existing
// detail rows are never overwritten (ON CONFLICT DO NOTHING), so re-running is
// safe after new writes have populated richer data.
func (d *DB) BackfillAssetModelV2(ctx context.Context, batchSize int) (AssetBackfillReport, error) {
	report := AssetBackfillReport{Phase: "details"}
	if batchSize <= 0 {
		batchSize = 500
	}
	// Resume from THIS phase's cursor. AssetModelState returns the newest phase
	// row, which after a full run is an ops sub-phase — using it here would rescan
	// the whole table on every startup.
	lastID := d.assetModelPhaseCursor(ctx, "details")

	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx,
			assetSelectCols+` WHERE id > ?1 ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return report, fmt.Errorf("query assets for backfill: %w", err)
		}
		assets, scanErr := scanAssets(rows)
		closeErr := rows.Close()
		if scanErr != nil {
			return report, fmt.Errorf("scan assets for backfill: %w", scanErr)
		}
		if closeErr != nil {
			return report, fmt.Errorf("close asset backfill rows: %w", closeErr)
		}
		if len(assets) == 0 {
			break
		}

		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return report, fmt.Errorf("begin asset backfill batch: %w", err)
		}
		failed := false
		for _, a := range assets {
			inserted, detailErr := upsertAssetDetailTx(tx, a)
			report.Processed++
			if detailErr != nil {
				// Do not advance past a failed row: stop this batch so the next
				// run retries it instead of silently skipping it forever.
				report.Failed++
				failed = true
				break
			}
			lastID = a.ID
			if inserted {
				report.Inserted++
			} else {
				report.Skipped++
			}
		}
		if err := tx.Commit(); err != nil {
			return report, fmt.Errorf("commit asset backfill batch: %w", err)
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, "details", batchNo, lastID); err != nil {
			return report, err
		}
		if failed || len(assets) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		if err := d.MarkAssetModelPhase(ctx, "details", 0, lastID); err != nil {
			return report, err
		}
	}
	report.LastID = lastID
	return report, nil
}

func detailKindFor(a *Asset) string {
	if a == nil {
		return ""
	}
	switch a.Type {
	case "root_domain", "subdomain", "ip", "app":
		return a.Type
	case "service":
		if a.ServiceType == "http" {
			return "web_page"
		}
		return "service"
	case "endpoint":
		return "api"
	default:
		return ""
	}
}

func upsertAssetDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	kind := detailKindFor(a)
	if kind == "" {
		return false, fmt.Errorf("unsupported asset type %q (asset %d)", a.Type, a.ID)
	}
	var (
		inserted bool
		err      error
	)
	switch kind {
	case "root_domain":
		inserted, err = upsertRootDomainDetailTx(tx, a)
	case "subdomain":
		inserted, err = upsertSubdomainDetailTx(tx, a)
	case "ip":
		inserted, err = upsertIPDetailTx(tx, a)
	case "service":
		inserted, err = upsertServiceDetailTx(tx, a)
	case "web_page":
		inserted, err = upsertWebPageDetailTx(tx, a)
	case "api":
		inserted, err = upsertAPIDetailTx(tx, a)
	case "app":
		inserted, err = upsertAppDetailTx(tx, a)
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(`UPDATE assets SET detail_kind=?1 WHERE id=?2`, kind, a.ID); err != nil {
		return false, fmt.Errorf("update assets.detail_kind for %d: %w", a.ID, err)
	}
	return inserted, nil
}

func execInserted(tx *sql.Tx, query string, args ...any) (bool, error) {
	res, err := tx.Exec(query, args...)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func upsertRootDomainDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	return execInserted(tx, `
INSERT INTO asset_root_domains(asset_id, domain, icp)
VALUES (?1, ?2, ?3)
ON CONFLICT(asset_id) DO NOTHING`, a.ID, a.Domain, a.ICP)
}

func upsertSubdomainDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	var rootID sql.NullInt64
	if a.RootDomain != "" {
		var id int64
		err := tx.QueryRow(`SELECT id FROM assets WHERE type='root_domain' AND domain=?1 LIMIT 1`, a.RootDomain).Scan(&id)
		if err == nil {
			rootID = sql.NullInt64{Int64: id, Valid: true}
		}
	}
	status := "unknown"
	if len(a.RecordValue) > 0 {
		status = "resolved"
	}
	return execInserted(tx, `
INSERT INTO asset_subdomains(asset_id, root_domain_asset_id, fqdn, status, http_alive)
VALUES (?1, ?2, ?3, ?4, NULL)
ON CONFLICT(asset_id) DO NOTHING`,
		a.ID, nullableInt64(rootID), a.Domain, status)
}

func upsertIPDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	version := 4
	if ip := net.ParseIP(a.IP); ip != nil && ip.To4() == nil {
		version = 6
	}
	segment := validSegmentID(tx, a.SegmentID)
	return execInserted(tx, `
INSERT INTO asset_ips(asset_id, ip, version, segment_id, c_segment, asn, asn_org, isp, country, city, os, banner)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', ?8, ?9, ?10, ?11)
ON CONFLICT(asset_id) DO NOTHING`,
		a.ID, a.IP, version, segment, a.CSegment, a.ASN, a.Org,
		a.Country, a.City, ptrString(a.OS), ptrString(a.Banner))
}

func upsertServiceDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	var ipAssetID sql.NullInt64
	if a.IP != "" {
		var id int64
		err := tx.QueryRow(`SELECT id FROM assets WHERE type='ip' AND ip=?1 LIMIT 1`, a.IP).Scan(&id)
		if err == nil {
			ipAssetID = sql.NullInt64{Int64: id, Valid: true}
		}
	}
	port := 0
	if a.Port != nil {
		port = *a.Port
	}
	return execInserted(tx, `
INSERT INTO asset_services(asset_id, ip_asset_id, port, protocol, state, service_type, service_name)
VALUES (?1, ?2, ?3, 'tcp', 'open', 'other', ?4)
ON CONFLICT DO NOTHING`,
		a.ID, nullableInt64(ipAssetID), port, a.ServiceName)
}

func upsertWebPageDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	u, _ := url.Parse(a.URL)
	scheme, host, path, query := "", "", "", ""
	port := 0
	if u != nil {
		scheme = u.Scheme
		host = u.Hostname()
		path = u.Path
		query = u.RawQuery
		port = urlPort(u, scheme, a.Port)
	}
	tech, _ := json.Marshal(a.Technologies)
	return execInserted(tx, `
INSERT INTO asset_web_pages(asset_id, url, url_hash, scheme, host, port, path, query,
    status_code, title, content_length, favicon_mmh3, technologies)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
ON CONFLICT DO NOTHING`,
		a.ID, a.URL, hashString(a.URL), scheme, host, port, path, query,
		backfillNullableInt(a.StatusCode), a.PageTitle, nullableInt64Ptr(a.ContentLength),
		a.FaviconMMH3, string(tech))
}

func upsertAPIDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	u, _ := url.Parse(a.URL)
	scheme, host, path, query := "", "", "", ""
	port := 0
	if u != nil {
		scheme = u.Scheme
		host = u.Hostname()
		path = u.Path
		query = u.RawQuery
		port = urlPort(u, scheme, a.Port)
	}
	pathTemplate := path
	if query != "" {
		pathTemplate += "?" + query
	}
	if pathTemplate == "" {
		pathTemplate = a.URL
	}
	params, _ := json.Marshal(a.Params)
	return execInserted(tx, `
INSERT INTO asset_apis(asset_id, method, scheme, host, port, url, path_template, path_sample,
    status_code, content_length, params)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
ON CONFLICT DO NOTHING`,
		a.ID, a.Method, scheme, host, port, a.URL, pathTemplate, path,
		backfillNullableInt(a.StatusCode), nullableInt64Ptr(a.ContentLength), string(params))
}

func upsertAppDetailTx(tx *sql.Tx, a *Asset) (bool, error) {
	return execInserted(tx, `
INSERT INTO asset_apps(asset_id, bundle_id, app_name, category, description, app_icp)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(asset_id) DO NOTHING`,
		a.ID, a.BundleID, a.AppName, a.Category, a.AppDescription, a.AppICP)
}

func backfillNullableInt(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableInt64Ptr(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableInt64(v sql.NullInt64) any {
	if !v.Valid {
		return nil
	}
	return v.Int64
}

func ptrString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

func hashString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func urlPort(u *url.URL, scheme string, fallback *int) int {
	if u != nil && u.Port() != "" {
		if n, err := strconv.Atoi(u.Port()); err == nil {
			return n
		}
	}
	if fallback != nil {
		return *fallback
	}
	if scheme == "https" {
		return 443
	}
	return 80
}

func validSegmentID(tx *sql.Tx, id *int64) any {
	if id == nil || *id <= 0 {
		return nil
	}
	var n int
	if err := tx.QueryRow(`SELECT count(*) FROM network_segments WHERE id=?1`, *id).Scan(&n); err != nil || n == 0 {
		return nil
	}
	return *id
}

// AssetServiceBackfillReport summarizes the open_ports/service-link backfill.
type AssetServiceBackfillReport struct {
	Phase     string `json:"phase"`
	Processed int    `json:"processed"`
	Created   int    `json:"created"`
	Reused    int    `json:"reused"`
	Failed    int    `json:"failed"`
	LastID    int64  `json:"last_id"`
}

// BackfillAssetServices materializes service assets from IP open_ports and
// links existing HTTP pages/APIs to the service that carries them. It runs after
// BackfillAssetModelV2 (details) and uses its own resumable services phase.
func (d *DB) BackfillAssetServices(ctx context.Context, batchSize int) (AssetServiceBackfillReport, error) {
	report := AssetServiceBackfillReport{Phase: "services"}
	if batchSize <= 0 {
		batchSize = 500
	}
	lastID := d.assetModelPhaseCursor(ctx, "services")

	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, assetSelectCols+`
WHERE id > ?1 AND (type='ip' OR (type='service' AND service_type='http') OR type='endpoint')
ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return report, fmt.Errorf("query assets for service backfill: %w", err)
		}
		assets, scanErr := scanAssets(rows)
		closeErr := rows.Close()
		if scanErr != nil {
			return report, fmt.Errorf("scan assets for service backfill: %w", scanErr)
		}
		if closeErr != nil {
			return report, fmt.Errorf("close service backfill rows: %w", closeErr)
		}
		if len(assets) == 0 {
			break
		}

		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return report, fmt.Errorf("begin service backfill batch: %w", err)
		}
		failed := false
		for _, a := range assets {
			report.Processed++
			created, reused, processErr := backfillServiceForAssetTx(tx, a)
			if processErr != nil {
				report.Failed++
				failed = true
				break
			}
			lastID = a.ID
			report.Created += created
			report.Reused += reused
		}
		if err := tx.Commit(); err != nil {
			return report, fmt.Errorf("commit service backfill batch: %w", err)
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, "services", batchNo, lastID); err != nil {
			return report, err
		}
		if failed || len(assets) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		if err := d.MarkAssetModelPhase(ctx, "services", 0, lastID); err != nil {
			return report, err
		}
	}
	report.LastID = lastID
	return report, nil
}

func backfillServiceForAssetTx(tx *sql.Tx, a *Asset) (created, reused int, err error) {
	switch {
	case a.Type == "ip":
		for _, p := range a.OpenPorts {
			port := backfillPort(p["port"])
			if port <= 0 {
				continue
			}
			name := backfillString(p["service"])
			if name == "" {
				name = "unknown"
			}
			_, isNew, err := ensureServiceAssetTx(tx, a.ID, a.ID, a.IP, "", port, "tcp", name, a.TaskIDs)
			if err != nil {
				return created, reused, err
			}
			if isNew {
				created++
			} else {
				reused++
			}
		}
		return created, reused, nil
	case a.Type == "service" && a.ServiceType == "http":
		u, parseErr := url.Parse(a.URL)
		if parseErr != nil || u == nil || u.Hostname() == "" {
			return 0, 0, nil
		}
		port := urlPort(u, u.Scheme, a.Port)
		ipAssetID, ipVal := resolveIPAssetTx(tx, a.IP, u.Hostname())
		serviceID, isNew, err := ensureServiceAssetTx(tx, a.ID, ipAssetID, ipVal, u.Hostname(), port, "tcp", u.Scheme, a.TaskIDs)
		if err != nil {
			return created, reused, err
		}
		if _, err := tx.Exec(`UPDATE asset_web_pages SET service_asset_id=?1 WHERE asset_id=?2`, serviceID, a.ID); err != nil {
			return created, reused, err
		}
		if isNew {
			created++
		} else {
			reused++
		}
		return created, reused, nil
	case a.Type == "endpoint":
		u, parseErr := url.Parse(a.URL)
		if parseErr != nil || u == nil || u.Hostname() == "" {
			return 0, 0, nil
		}
		port := urlPort(u, u.Scheme, a.Port)
		ipAssetID, ipVal := resolveIPAssetTx(tx, a.IP, u.Hostname())
		serviceID, isNew, err := ensureServiceAssetTx(tx, a.ID, ipAssetID, ipVal, u.Hostname(), port, "tcp", u.Scheme, a.TaskIDs)
		if err != nil {
			return created, reused, err
		}
		var pageID sql.NullInt64
		var id int64
		if err := tx.QueryRow(`
SELECT wp.asset_id
FROM asset_web_pages wp
JOIN assets page ON page.id = wp.asset_id
WHERE wp.host=?1 AND wp.port=?2
ORDER BY page.id LIMIT 1`, u.Hostname(), port).Scan(&id); err == nil {
			pageID = sql.NullInt64{Int64: id, Valid: true}
		}
		if _, err := tx.Exec(`
UPDATE asset_apis
SET service_asset_id=?1,
    page_asset_id=COALESCE(?2, page_asset_id)
WHERE asset_id=?3`, serviceID, nullableInt64(pageID), a.ID); err != nil {
			return created, reused, err
		}
		if isNew {
			created++
		} else {
			reused++
		}
		return created, reused, nil
	default:
		return 0, 0, nil
	}
}

// ensureServiceAssetTx returns the id of a service asset keyed by
// (ip, port, protocol) when an IP asset exists, or by (host, port) when only a
// hostname is known. It creates the root asset + asset_services detail on first
// use, copies task links from the source asset, and is idempotent on re-run.
func ensureServiceAssetTx(tx *sql.Tx, sourceAssetID, ipAssetID int64, ip, host string, port int, protocol, serviceName string, taskIDs []int64) (int64, bool, error) {
	if port <= 0 {
		return 0, false, fmt.Errorf("service port must be positive")
	}
	var (
		id      int64
		found   bool
		scanErr error
	)
	if ip != "" {
		scanErr = tx.QueryRow(`
SELECT id FROM assets
WHERE type='service' AND service_type='other' AND COALESCE(ip,'')=?1 AND port=?2
ORDER BY id LIMIT 1`, ip, port).Scan(&id)
		found = scanErr == nil
	} else if host != "" {
		scanErr = tx.QueryRow(`
SELECT id FROM assets
WHERE type='service' AND service_type='other'
  AND COALESCE(domain,'')=?1 AND COALESCE(ip,'')='' AND port=?2
ORDER BY id LIMIT 1`, host, port).Scan(&id)
		found = scanErr == nil
	}
	if scanErr != nil && scanErr != sql.ErrNoRows {
		return 0, false, scanErr
	}

	if !found {
		var companyID sql.NullInt64
		var companySource string
		if err := tx.QueryRow(`SELECT company_id, company_source FROM assets WHERE id=?1`, sourceAssetID).Scan(&companyID, &companySource); err != nil {
			return 0, false, err
		}
		if companySource == "" {
			companySource = "explicit"
		}
		if taskIDs == nil {
			taskIDs = []int64{}
		}
		taskJSON, _ := json.Marshal(taskIDs)
		domain := ""
		if ip == "" {
			domain = host
		}
		if err := tx.QueryRow(`
INSERT INTO assets(type, company_id, company_source, task_ids, domain, ip, port,
    service_type, service_name, source_type, detail_kind)
VALUES ('service', ?1, ?2, ?3, ?4, ?5, ?6, 'other', ?7, 'migration', 'service')
RETURNING id`,
			nullableInt64(companyID), companySource, string(taskJSON), domain, ip, port, serviceName,
		).Scan(&id); err != nil {
			return 0, false, fmt.Errorf("insert service asset: %w", err)
		}
	} else {
		if _, err := tx.Exec(`
UPDATE assets SET
    service_name = COALESCE(NULLIF(service_name,''), ?1),
    detail_kind = 'service'
WHERE id=?2`, serviceName, id); err != nil {
			return 0, false, err
		}
	}

	var ipAsset any
	if ipAssetID > 0 {
		ipAsset = ipAssetID
	}
	if _, err := tx.Exec(`
INSERT INTO asset_services(asset_id, ip_asset_id, port, protocol, state, service_type, service_name)
VALUES (?1, ?2, ?3, ?4, 'open', 'other', ?5)
ON CONFLICT(asset_id) DO NOTHING`,
		id, ipAsset, port, protocol, serviceName); err != nil {
		return 0, false, fmt.Errorf("insert service detail: %w", err)
	}

	if _, err := tx.Exec(`
INSERT OR IGNORE INTO task_asset_links(task_id, asset_id, source, source_summary, source_node_id)
SELECT task_id, ?1, 'migration', '从资产 #' || ?2 || ' 拆分服务', source_node_id
FROM task_asset_links WHERE asset_id=?2`, id, sourceAssetID); err != nil {
		return 0, false, err
	}
	return id, !found, nil
}

// EnsureServiceAssetForEndpoint is the write-path entry used by future asset
// upserts; backfill uses the transaction-scoped helper directly.
func (s *AssetStore) EnsureServiceAssetForEndpoint(ipAssetID int64, port int, protocol, serviceName string, taskIDs []int64) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if ipAssetID <= 0 || port <= 0 {
		return 0, fmt.Errorf("ip asset id and port are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	var ip string
	if err := tx.QueryRow(`SELECT COALESCE(ip,'') FROM assets WHERE id=?1 AND type='ip'`, ipAssetID).Scan(&ip); err != nil {
		return 0, fmt.Errorf("load ip asset %d: %w", ipAssetID, err)
	}
	id, _, err := ensureServiceAssetTx(tx, ipAssetID, ipAssetID, ip, "", port, protocol, serviceName, taskIDs)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func resolveIPAssetTx(tx *sql.Tx, ip, host string) (int64, string) {
	if ip != "" {
		var id int64
		if err := tx.QueryRow(`SELECT id FROM assets WHERE type='ip' AND ip=?1 LIMIT 1`, ip).Scan(&id); err == nil {
			return id, ip
		}
	}
	if host == "" {
		return 0, ""
	}
	var subID int64
	if err := tx.QueryRow(`SELECT id FROM assets WHERE type='subdomain' AND domain=?1 ORDER BY id LIMIT 1`, host).Scan(&subID); err == nil {
		var raw string
		if err := tx.QueryRow(`SELECT COALESCE(record_value,'[]') FROM assets WHERE id=?1`, subID).Scan(&raw); err == nil {
			var values []string
			if json.Unmarshal([]byte(raw), &values) == nil {
				for _, ipValue := range values {
					var id int64
					if err := tx.QueryRow(`SELECT id FROM assets WHERE type='ip' AND ip=?1 LIMIT 1`, ipValue).Scan(&id); err == nil {
						return id, ipValue
					}
				}
			}
		}
	}
	var id int64
	var ipValue string
	if err := tx.QueryRow(`
SELECT id, ip FROM assets
WHERE type='ip' AND EXISTS (SELECT 1 FROM json_each(bound_domains) je WHERE je.value=?1)
ORDER BY id LIMIT 1`, host).Scan(&id, &ipValue); err == nil {
		return id, ipValue
	}
	return 0, ""
}

func backfillPort(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(x)
		return n
	default:
		return 0
	}
}

func backfillString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// AssetMetadataBackfillReport summarizes status/category/tag/DNS backfill.
type AssetMetadataBackfillReport struct {
	Phase          string `json:"phase"`
	Processed      int    `json:"processed"`
	StatusInserted int    `json:"status_inserted"`
	CategoryLinks  int    `json:"category_links"`
	TagLinks       int    `json:"tag_links"`
	DNSInserted    int    `json:"dns_inserted"`
	Failed         int    `json:"failed"`
	LastID         int64  `json:"last_id"`
}

// BackfillAssetMetadata backfills current status, categories/tags and DNS rows
// from the legacy columns. It never overwrites an existing asset_status row and
// re-running it is idempotent.
func (d *DB) BackfillAssetMetadata(ctx context.Context, batchSize int) (AssetMetadataBackfillReport, error) {
	report := AssetMetadataBackfillReport{Phase: "metadata"}
	if batchSize <= 0 {
		batchSize = 500
	}
	if err := d.Assets().EnsureDefaultAssetCategories(0); err != nil {
		return report, err
	}
	lastID := d.assetModelPhaseCursor(ctx, "metadata")

	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, assetSelectCols+` WHERE id > ?1 ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return report, fmt.Errorf("query assets for metadata backfill: %w", err)
		}
		assets, scanErr := scanAssets(rows)
		closeErr := rows.Close()
		if scanErr != nil {
			return report, fmt.Errorf("scan assets for metadata backfill: %w", scanErr)
		}
		if closeErr != nil {
			return report, fmt.Errorf("close metadata backfill rows: %w", closeErr)
		}
		if len(assets) == 0 {
			break
		}

		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return report, fmt.Errorf("begin metadata backfill batch: %w", err)
		}
		failed := false
		for _, a := range assets {
			report.Processed++
			statusInserted, err := backfillAssetStatusTx(tx, a)
			if err != nil {
				report.Failed++
				failed = true
				break
			}
			if statusInserted {
				report.StatusInserted++
			}
			categoryLinks, tagLinks, err := backfillAssetCategoriesTx(tx, a)
			if err != nil {
				report.Failed++
				failed = true
				break
			}
			report.CategoryLinks += categoryLinks
			report.TagLinks += tagLinks
			if err := backfillAssetNetworkPositionTx(tx, a); err != nil {
				report.Failed++
				failed = true
				break
			}
			dnsInserted, err := backfillAssetDNSTx(tx, a)
			if err != nil {
				report.Failed++
				failed = true
				break
			}
			report.DNSInserted += dnsInserted
			lastID = a.ID
		}
		if err := tx.Commit(); err != nil {
			return report, fmt.Errorf("commit metadata backfill batch: %w", err)
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, "metadata", batchNo, lastID); err != nil {
			return report, err
		}
		if failed || len(assets) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		if err := d.MarkAssetModelPhase(ctx, "metadata", 0, lastID); err != nil {
			return report, err
		}
	}
	report.LastID = lastID
	return report, nil
}

func backfillAssetStatusTx(tx *sql.Tx, a *Asset) (bool, error) {
	status := strings.TrimSpace(a.AssetStatus)
	var probe map[string]any
	if p, ok := a.Extra["probe"].(map[string]any); ok {
		probe = p
		if status == "" {
			status = strings.TrimSpace(backfillString(p["status"]))
		}
	}
	if status == "" {
		return false, nil
	}
	online := "unknown"
	switch status {
	case "alive", "online":
		online = "online"
	case "offline":
		online = "offline"
	}
	method, checkedAt := "", ""
	latency := 0
	if probe != nil {
		method = backfillString(probe["method"])
		checkedAt = backfillString(probe["at"])
		latency = backfillPort(probe["latency_ms"])
	}
	in := AssetStatusInput{
		AssetID:        a.ID,
		OnlineStatus:   online,
		ActivityLevel:  "unknown",
		CheckMethod:    method,
		ResponseTimeMS: latency,
		LastCheckedAt:  checkedAt,
		Detail:         probe,
	}
	if online == "online" {
		in.LastOnlineAt = checkedAt
	} else if online == "offline" {
		in.LastOfflineAt = checkedAt
	}
	inserted, err := insertAssetStatusIfMissingTx(tx, in)
	if err != nil || !inserted {
		return inserted, err
	}
	return true, insertAssetStatusEventTx(tx, AssetStatusEventInput{
		AssetID:   a.ID,
		EventType: online,
		OldValue:  map[string]any{},
		NewValue: map[string]any{
			"online_status":  online,
			"activity_level": "unknown",
			"activity_score": 0,
		},
		Source:    "backfill",
		CheckedAt: checkedAt,
		Detail:    probe,
	})
}

func backfillAssetCategoriesTx(tx *sql.Tx, a *Asset) (categoryLinks, tagLinks int, err error) {
	companyID := int64(0)
	if a.CompanyID != nil {
		companyID = *a.CompanyID
	}
	if strings.TrimSpace(a.Category) != "" {
		code := legacyCategoryCode(a.Category)
		categoryID, err := ensureAssetCategoryTx(tx, companyID, code, a.Category, "business_system")
		if err != nil {
			return categoryLinks, tagLinks, err
		}
		added, err := linkAssetCategoryTx(tx, a.ID, categoryID)
		if err != nil {
			return categoryLinks, tagLinks, err
		}
		if added {
			categoryLinks++
		}
		if _, err := tx.Exec(`UPDATE assets SET primary_category_id=?1 WHERE id=?2 AND primary_category_id=0`,
			categoryID, a.ID); err != nil {
			return categoryLinks, tagLinks, err
		}
	}
	for _, tag := range a.Tags {
		if strings.TrimSpace(tag) == "" {
			continue
		}
		tagID, err := ensureAssetTagTx(tx, companyID, tag, "custom")
		if err != nil {
			return categoryLinks, tagLinks, err
		}
		added, err := linkAssetTagTx(tx, a.ID, tagID)
		if err != nil {
			return categoryLinks, tagLinks, err
		}
		if added {
			tagLinks++
		}
	}
	return categoryLinks, tagLinks, nil
}

// backfillAssetNetworkPositionTx derives the external/internal projection from
// the asset's network segment layer. It never overwrites a value already set by
// a manual task-context patch.
func backfillAssetNetworkPositionTx(tx *sql.Tx, a *Asset) error {
	position := ""
	switch strings.ToLower(strings.TrimSpace(a.SegmentLayer)) {
	case "internet", "external", "boundary", "dmz":
		position = "external"
	case "internal":
		position = "internal"
	}
	if position == "" {
		return nil
	}
	_, err := tx.Exec(`
UPDATE assets SET network_position=?1
WHERE id=?2 AND (network_position IS NULL OR network_position='' OR network_position='unknown')`,
		position, a.ID)
	return err
}

func backfillAssetDNSTx(tx *sql.Tx, a *Asset) (int, error) {
	if len(a.RecordValue) == 0 {
		return 0, nil
	}
	recordType := strings.TrimSpace(a.RecordType)
	if recordType == "" {
		recordType = "A"
	}
	inserted := 0
	for _, value := range a.RecordValue {
		if strings.TrimSpace(value) == "" {
			continue
		}
		_, isNew, err := upsertDNSRecordTx(tx, DNSRecordInput{
			AssetID:    a.ID,
			RecordType: recordType,
			Value:      value,
			Source:     "backfill",
		})
		if err != nil {
			return inserted, err
		}
		if isNew {
			inserted++
		}
	}
	return inserted, nil
}

// AssetOpsBackfillReport summarizes the credential/path/privilege/intel
// backfill.
type AssetOpsBackfillReport struct {
	Phase       string `json:"phase"`
	Credentials int    `json:"credentials"`
	Privileges  int    `json:"privileges"`
	AccessPaths int    `json:"access_paths"`
	Intel       int    `json:"intel"`
	Failed      int    `json:"failed"`
}

// BackfillAssetOps migrates legacy auth/host_access/pivots/task_intelligence
// into the normalized operations tables. network_paths is intentionally left
// alone: it is network topology, not an attack access path.
func (d *DB) BackfillAssetOps(ctx context.Context, batchSize int) (AssetOpsBackfillReport, error) {
	report := AssetOpsBackfillReport{Phase: "ops"}
	if batchSize <= 0 {
		batchSize = 500
	}
	if err := d.backfillCredentialsFromAssetAuth(ctx, batchSize, &report); err != nil {
		return report, err
	}
	if err := d.backfillCredentialsFromIntelligence(ctx, batchSize, &report); err != nil {
		return report, err
	}
	if err := d.backfillPrivilegesFromHostAccess(ctx, batchSize, &report); err != nil {
		return report, err
	}
	if err := d.backfillAccessPathsFromPivots(ctx, batchSize, &report); err != nil {
		return report, err
	}
	if err := d.backfillIntelFromIntelligence(ctx, batchSize, &report); err != nil {
		return report, err
	}
	return report, nil
}

func (d *DB) assetModelPhaseCursor(ctx context.Context, phase string) int64 {
	var last int64
	if err := d.QueryRowContext(ctx,
		`SELECT last_id FROM asset_model_migration WHERE phase=?1`, phase).Scan(&last); err != nil {
		return 0
	}
	return last
}

func (d *DB) backfillCredentialsFromAssetAuth(ctx context.Context, batchSize int, report *AssetOpsBackfillReport) error {
	const phase = "credentials_assets"
	lastID := d.assetModelPhaseCursor(ctx, phase)
	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, assetSelectCols+` WHERE id > ?1 ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return err
		}
		assets, scanErr := scanAssets(rows)
		closeErr := rows.Close()
		if scanErr != nil {
			return scanErr
		}
		if closeErr != nil {
			return closeErr
		}
		if len(assets) == 0 {
			break
		}
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, a := range assets {
			lastID = a.ID
			for _, item := range a.Auth {
				in := credentialFromAuthItem(a, item)
				if in.SecretValue == "" {
					continue
				}
				_, inserted, err := upsertAssetCredentialTx(tx, in)
				if err != nil {
					report.Failed++
					continue
				}
				if inserted {
					report.Credentials++
				}
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, phase, batchNo, lastID); err != nil {
			return err
		}
		if len(assets) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		return d.MarkAssetModelPhase(ctx, phase, 0, lastID)
	}
	return nil
}

func credentialFromAuthItem(a *Asset, item map[string]any) AssetCredentialInput {
	username := backfillString(item["username"])
	token := backfillString(item["token"])
	cookie := backfillString(item["cookie"])
	password := backfillString(item["password"])
	secret, credType := "", "other"
	switch {
	case token != "":
		secret, credType = token, "token"
	case cookie != "":
		secret, credType = cookie, "cookie"
	case password != "":
		secret, credType = password, "password"
	}
	company, firstTask := int64(0), int64(0)
	if a.CompanyID != nil {
		company = *a.CompanyID
	}
	if len(a.TaskIDs) > 0 {
		firstTask = a.TaskIDs[0]
	}
	extra, _ := json.Marshal(map[string]any{
		"type":        backfillString(item["type"]),
		"description": backfillString(item["description"]),
	})
	return AssetCredentialInput{
		CompanyID:      company,
		FirstTaskID:    firstTask,
		CredentialType: credType,
		Account:        username,
		Domain:         a.Domain,
		SecretValue:    secret,
		SecretExtra:    string(extra),
		TargetAssetID:  a.ID,
		Source:         "asset_auth",
		Status:         "unknown",
	}
}

func (d *DB) backfillCredentialsFromIntelligence(ctx context.Context, batchSize int, report *AssetOpsBackfillReport) error {
	const phase = "credentials_intel"
	lastID := d.assetModelPhaseCursor(ctx, phase)
	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, `
SELECT id, task_id, title, content, evidence, confidence, status, asset_ids
FROM task_intelligence
WHERE kind='credential' AND id > ?1
ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return err
		}
		type row struct {
			id         int64
			taskID     int64
			title      string
			content    string
			evidence   string
			confidence string
			status     string
			assetIDs   string
		}
		var items []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.taskID, &r.title, &r.content, &r.evidence, &r.confidence, &r.status, &r.assetIDs); err != nil {
				_ = rows.Close()
				return err
			}
			items = append(items, r)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		if len(items) == 0 {
			break
		}
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, r := range items {
			lastID = r.id
			company := d.companyIDForTaskTx(tx, r.taskID)
			status := "unknown"
			if strings.Contains(strings.ToLower(r.status), "verified") {
				status = "valid"
			}
			in := AssetCredentialInput{
				CompanyID:      company,
				FirstTaskID:    r.taskID,
				CredentialType: "password",
				Account:        r.title,
				SecretValue:    r.content,
				SecretExtra:    marshalObject(map[string]any{"confidence": r.confidence, "status": r.status, "evidence": r.evidence}),
				TargetAssetID:  firstJSONID(r.assetIDs),
				Source:         "task_intelligence",
				Status:         status,
			}
			_, inserted, err := upsertAssetCredentialTx(tx, in)
			if err != nil {
				report.Failed++
				continue
			}
			if inserted {
				report.Credentials++
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, phase, batchNo, lastID); err != nil {
			return err
		}
		if len(items) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		return d.MarkAssetModelPhase(ctx, phase, 0, lastID)
	}
	return nil
}

func (d *DB) backfillPrivilegesFromHostAccess(ctx context.Context, batchSize int, report *AssetOpsBackfillReport) error {
	const phase = "privileges"
	lastID := d.assetModelPhaseCursor(ctx, phase)
	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, `
SELECT id, task_id, asset_id, kind, privilege, username, credential_ref, pivot_id, status, evidence
FROM host_access WHERE id > ?1 ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return err
		}
		type row struct {
			id, taskID, assetID, pivotID                               int64
			kind, privilege, username, credentialRef, status, evidence string
		}
		var items []row
		for rows.Next() {
			var r row
			var pivot sql.NullInt64
			if err := rows.Scan(&r.id, &r.taskID, &r.assetID, &r.kind, &r.privilege, &r.username, &r.credentialRef, &pivot, &r.status, &r.evidence); err != nil {
				_ = rows.Close()
				return err
			}
			if pivot.Valid {
				r.pivotID = pivot.Int64
			}
			items = append(items, r)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		if len(items) == 0 {
			break
		}
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, r := range items {
			lastID = r.id
			level := "user"
			switch r.privilege {
			case "admin":
				level = "admin"
			case "system":
				level = "system"
			case "domain_admin":
				level = "domain_admin"
			}
			status := "active"
			switch r.status {
			case "lost":
				status = "expired"
			case "closed":
				status = "revoked"
			}
			in := AssetPrivilegeInput{
				CompanyID:      d.companyIDForTaskTx(tx, r.taskID),
				TaskID:         r.taskID,
				AssetID:        r.assetID,
				TargetScope:    "host",
				Account:        r.username,
				PrivilegeLevel: level,
				AccessMethod:   "valid_account",
				Status:         status,
				Evidence:       marshalObject(map[string]any{"legacy_kind": r.kind, "credential_ref": r.credentialRef, "evidence": r.evidence}),
			}
			_, inserted, err := upsertAssetPrivilegeTx(tx, in)
			if err != nil {
				report.Failed++
				continue
			}
			if inserted {
				report.Privileges++
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, phase, batchNo, lastID); err != nil {
			return err
		}
		if len(items) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		return d.MarkAssetModelPhase(ctx, phase, 0, lastID)
	}
	return nil
}

func (d *DB) backfillAccessPathsFromPivots(ctx context.Context, batchSize int, report *AssetOpsBackfillReport) error {
	const phase = "access_paths"
	lastID := d.assetModelPhaseCursor(ctx, phase)
	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, `
SELECT id, task_id, entry_asset_id, kind, listen_host, listen_port, proxy_url,
       remote_host, remote_port, target_cidr, target_segment_id, status, owner_phase, evidence
FROM pivots WHERE id > ?1 ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return err
		}
		type row struct {
			id, taskID, entryAssetID, targetSegmentID int64
			listenPort, remotePort                    sql.NullInt64
			kind, listenHost, proxyURL                string
			remoteHost, targetCIDR                    string
			status, ownerPhase, evidence              string
		}
		var items []row
		for rows.Next() {
			var r row
			var entry, segment sql.NullInt64
			if err := rows.Scan(&r.id, &r.taskID, &entry, &r.kind, &r.listenHost, &r.listenPort,
				&r.proxyURL, &r.remoteHost, &r.remotePort, &r.targetCIDR, &segment,
				&r.status, &r.ownerPhase, &r.evidence); err != nil {
				_ = rows.Close()
				return err
			}
			if entry.Valid {
				r.entryAssetID = entry.Int64
			}
			if segment.Valid {
				r.targetSegmentID = segment.Int64
			}
			items = append(items, r)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		if len(items) == 0 {
			break
		}
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, r := range items {
			lastID = r.id
			pathType, status, availability := "tunnel", "available", "available"
			switch r.kind {
			case "socks5", "http":
				pathType = "proxy"
			case "port_forward", "reverse_http":
				pathType = "tunnel"
			}
			switch r.status {
			case "closed":
				status, availability = "closed", "unavailable"
			case "failed":
				status, availability = "failed", "unavailable"
			}
			notes := "target_segment_id: " + int64String(r.targetSegmentID) +
				"; target_cidr: " + r.targetCIDR + "; proxy: " + r.proxyURL +
				"; listen: " + r.listenHost + ":" + intString(r.listenPort) +
				"; remote: " + r.remoteHost + ":" + intString(r.remotePort)
			in := AssetAccessPathInput{
				CompanyID:             d.companyIDForTaskTx(tx, r.taskID),
				TaskID:                r.taskID,
				Name:                  r.kind + " pivot #" + int64String(r.id),
				PathType:              pathType,
				Direction:             "external_to_internal",
				EntryAssetID:          r.entryAssetID,
				SourceNetworkPosition: "external",
				TargetNetworkPosition: "internal",
				Status:                status,
				Availability:          availability,
				PivotID:               r.id,
				Evidence:              marshalObject(map[string]any{"legacy_phase": r.ownerPhase, "evidence": r.evidence}),
				Notes:                 notes,
			}
			_, inserted, err := upsertAssetAccessPathTx(tx, in)
			if err != nil {
				report.Failed++
				continue
			}
			if inserted {
				report.AccessPaths++
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, phase, batchNo, lastID); err != nil {
			return err
		}
		if len(items) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		return d.MarkAssetModelPhase(ctx, phase, 0, lastID)
	}
	return nil
}

func (d *DB) backfillIntelFromIntelligence(ctx context.Context, batchSize int, report *AssetOpsBackfillReport) error {
	const phase = "intel"
	lastID := d.assetModelPhaseCursor(ctx, phase)
	batchNo := 0
	for {
		rows, err := d.QueryContext(ctx, `
SELECT id, task_id, kind, title, content, evidence, confidence, status, asset_ids, created_at
FROM task_intelligence
WHERE kind IN ('lead','sensitive_data') AND id > ?1
ORDER BY id LIMIT ?2`, lastID, batchSize)
		if err != nil {
			return err
		}
		type row struct {
			id, taskID                     int64
			kind, title, content, evidence string
			confidence, status, assetIDs   string
			createdAt                      string
		}
		var items []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.taskID, &r.kind, &r.title, &r.content, &r.evidence,
				&r.confidence, &r.status, &r.assetIDs, &r.createdAt); err != nil {
				_ = rows.Close()
				return err
			}
			items = append(items, r)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		if len(items) == 0 {
			break
		}
		tx, err := d.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		for _, r := range items {
			lastID = r.id
			confidence := 0.5
			if r.confidence == "observed" {
				confidence = 1
			}
			sensitivity := "medium"
			if r.kind == "sensitive_data" {
				sensitivity = "high"
			}
			in := AssetIntelItemInput{
				CompanyID:       d.companyIDForTaskTx(tx, r.taskID),
				TaskID:          r.taskID,
				IntelType:       r.kind,
				Title:           r.title,
				Value:           r.content,
				NormalizedValue: hashString(r.title + "\x00" + r.content),
				Attributes:      marshalObject(map[string]any{"confidence": r.confidence, "status": r.status, "evidence": r.evidence}),
				Source:          "task_intelligence",
				Confidence:      confidence,
				Sensitivity:     sensitivity,
				RelatedAssetID:  firstJSONID(r.assetIDs),
				Status:          "new",
				CollectedAt:     r.createdAt,
				Sources:         "[]",
			}
			_, inserted, err := recordAssetIntelItemTx(tx, in)
			if err != nil {
				report.Failed++
				continue
			}
			if inserted {
				report.Intel++
			}
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		batchNo++
		if err := d.MarkAssetModelPhase(ctx, phase, batchNo, lastID); err != nil {
			return err
		}
		if len(items) < batchSize {
			break
		}
	}
	if batchNo == 0 {
		return d.MarkAssetModelPhase(ctx, phase, 0, lastID)
	}
	return nil
}

func (d *DB) companyIDForTaskTx(tx *sql.Tx, taskID int64) int64 {
	var company sql.NullInt64
	_ = tx.QueryRow(`SELECT company_id FROM tasks WHERE id=?1`, taskID).Scan(&company)
	if company.Valid {
		return company.Int64
	}
	return 0
}

func firstJSONID(raw string) int64 {
	var ids []int64
	if json.Unmarshal([]byte(raw), &ids) == nil && len(ids) > 0 {
		return ids[0]
	}
	return 0
}

func intString(v sql.NullInt64) string {
	if !v.Valid {
		return ""
	}
	return strconv.FormatInt(v.Int64, 10)
}

func int64String(v int64) string {
	return strconv.FormatInt(v, 10)
}
