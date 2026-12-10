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
	state, err := d.AssetModelState(ctx)
	if err != nil {
		return report, err
	}
	lastID := int64(0)
	if state.Phase == "details" {
		lastID = state.LastID
	}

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
		for _, a := range assets {
			inserted, detailErr := upsertAssetDetailTx(tx, a)
			report.Processed++
			lastID = a.ID
			if detailErr != nil {
				report.Failed++
				continue
			}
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
		if len(assets) < batchSize {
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
