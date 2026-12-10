package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
)

// Dual-write helpers: every legacy upsert keeps writing the assets root (for
// old readers) and now also writes the normalized detail row + hot projection
// inside the same transaction. Detail updates are idempotent; an empty update
// value never erases an existing observation.

func setAssetDetailKindTx(tx *sql.Tx, assetID int64, kind string) error {
	if _, err := tx.Exec(`UPDATE assets SET detail_kind = ?1 WHERE id = ?2`, kind, assetID); err != nil {
		return fmt.Errorf("set detail_kind %d: %w", assetID, err)
	}
	return nil
}

func writeRootDomainDetailTx(tx *sql.Tx, assetID int64, domain, icp string) error {
	if _, err := tx.Exec(`
INSERT INTO asset_root_domains(asset_id, domain, icp)
VALUES (?1, ?2, ?3)
ON CONFLICT(asset_id) DO UPDATE SET
    domain = EXCLUDED.domain,
    icp = CASE WHEN EXCLUDED.icp <> '' THEN EXCLUDED.icp ELSE asset_root_domains.icp END,
    updated_at = CURRENT_TIMESTAMP`, assetID, domain, icp); err != nil {
		return fmt.Errorf("upsert root detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "root_domain")
}

func writeIPDetailTx(tx *sql.Tx, assetID int64, ip, cseg, asn, asnOrg, country, city, osName, banner string) error {
	version := 4
	if parsed := net.ParseIP(ip); parsed != nil && parsed.To4() == nil {
		version = 6
	}
	if _, err := tx.Exec(`
INSERT INTO asset_ips(asset_id, ip, version, c_segment, asn, asn_org, country, city, os, banner)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT(asset_id) DO UPDATE SET
    ip = EXCLUDED.ip,
    version = EXCLUDED.version,
    c_segment = CASE WHEN EXCLUDED.c_segment <> '' THEN EXCLUDED.c_segment ELSE asset_ips.c_segment END,
    asn = CASE WHEN EXCLUDED.asn <> '' THEN EXCLUDED.asn ELSE asset_ips.asn END,
    asn_org = CASE WHEN EXCLUDED.asn_org <> '' THEN EXCLUDED.asn_org ELSE asset_ips.asn_org END,
    country = CASE WHEN EXCLUDED.country <> '' THEN EXCLUDED.country ELSE asset_ips.country END,
    city = CASE WHEN EXCLUDED.city <> '' THEN EXCLUDED.city ELSE asset_ips.city END,
    os = CASE WHEN EXCLUDED.os <> '' THEN EXCLUDED.os ELSE asset_ips.os END,
    banner = CASE WHEN EXCLUDED.banner <> '' THEN EXCLUDED.banner ELSE asset_ips.banner END,
    updated_at = CURRENT_TIMESTAMP`,
		assetID, ip, version, cseg, asn, asnOrg, country, city, osName, banner); err != nil {
		return fmt.Errorf("upsert ip detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "ip")
}

func writeSubdomainDetailTx(tx *sql.Tx, assetID int64, fqdn, rootDomain string, resolved bool) error {
	var rootID any
	if rootDomain != "" {
		var id int64
		if err := tx.QueryRow(`SELECT id FROM assets WHERE type='root_domain' AND domain = ?1 LIMIT 1`, rootDomain).Scan(&id); err == nil {
			rootID = id
		} else if err != sql.ErrNoRows {
			return err
		}
	}
	status := "unknown"
	if resolved {
		status = "resolved"
	}
	if _, err := tx.Exec(`
INSERT INTO asset_subdomains(asset_id, root_domain_asset_id, fqdn, status)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT(asset_id) DO UPDATE SET
    root_domain_asset_id = COALESCE(EXCLUDED.root_domain_asset_id, asset_subdomains.root_domain_asset_id),
    fqdn = EXCLUDED.fqdn,
    status = CASE WHEN EXCLUDED.status <> 'unknown' THEN EXCLUDED.status ELSE asset_subdomains.status END,
    updated_at = CURRENT_TIMESTAMP`, assetID, rootID, fqdn, status); err != nil {
		return fmt.Errorf("upsert subdomain detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "subdomain")
}

func writeAppDetailTx(tx *sql.Tx, assetID int64, bundleID, name, category, description, icp string) error {
	if _, err := tx.Exec(`
INSERT INTO asset_apps(asset_id, bundle_id, app_name, category, description, app_icp)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(asset_id) DO UPDATE SET
    bundle_id = CASE WHEN EXCLUDED.bundle_id <> '' THEN EXCLUDED.bundle_id ELSE asset_apps.bundle_id END,
    app_name = EXCLUDED.app_name,
    category = CASE WHEN EXCLUDED.category <> '' THEN EXCLUDED.category ELSE asset_apps.category END,
    description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE asset_apps.description END,
    app_icp = CASE WHEN EXCLUDED.app_icp <> '' THEN EXCLUDED.app_icp ELSE asset_apps.app_icp END,
    updated_at = CURRENT_TIMESTAMP`, assetID, bundleID, name, category, description, icp); err != nil {
		return fmt.Errorf("upsert app detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "app")
}

func writeServiceDetailTx(tx *sql.Tx, assetID, ipAssetID int64, port int, protocol, serviceType, serviceName string) error {
	if protocol == "" {
		protocol = "tcp"
	}
	if serviceType == "" {
		serviceType = "other"
	}
	var ipAsset any
	if ipAssetID > 0 {
		ipAsset = ipAssetID
	}
	if _, err := tx.Exec(`
INSERT INTO asset_services(asset_id, ip_asset_id, port, protocol, state, service_type, service_name)
VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6)
ON CONFLICT(asset_id) DO UPDATE SET
    ip_asset_id = COALESCE(EXCLUDED.ip_asset_id, asset_services.ip_asset_id),
    port = EXCLUDED.port,
    protocol = EXCLUDED.protocol,
    service_type = EXCLUDED.service_type,
    service_name = EXCLUDED.service_name,
    updated_at = CURRENT_TIMESTAMP`,
		assetID, ipAsset, port, protocol, serviceType, serviceName); err != nil {
		return fmt.Errorf("upsert service detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "service")
}

func writeWebPageDetailTx(tx *sql.Tx, assetID, serviceAssetID int64, rawURL string, portFallback int,
	statusCode *int, title, favicon string, contentLength *int64, technologies []string) error {
	u, _ := url.Parse(rawURL)
	scheme, host, path, query := "", "", "", ""
	port := portFallback
	if u != nil {
		scheme = u.Scheme
		host = u.Hostname()
		path = u.Path
		query = u.RawQuery
		port = urlPort(u, scheme, &portFallback)
	}
	tech, _ := json.Marshal(technologies)
	var serviceAsset any
	if serviceAssetID > 0 {
		serviceAsset = serviceAssetID
	}
	var status any
	if statusCode != nil {
		status = *statusCode
	}
	var length any
	if contentLength != nil {
		length = *contentLength
	}
	if _, err := tx.Exec(`
INSERT INTO asset_web_pages(asset_id, service_asset_id, url, url_hash, scheme, host, port, path,
    query, status_code, title, content_length, favicon_mmh3, technologies)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
ON CONFLICT(asset_id) DO UPDATE SET
    service_asset_id = COALESCE(EXCLUDED.service_asset_id, asset_web_pages.service_asset_id),
    url = EXCLUDED.url,
    url_hash = EXCLUDED.url_hash,
    scheme = EXCLUDED.scheme,
    host = EXCLUDED.host,
    port = EXCLUDED.port,
    path = EXCLUDED.path,
    query = EXCLUDED.query,
    status_code = COALESCE(EXCLUDED.status_code, asset_web_pages.status_code),
    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE asset_web_pages.title END,
    content_length = COALESCE(EXCLUDED.content_length, asset_web_pages.content_length),
    favicon_mmh3 = CASE WHEN EXCLUDED.favicon_mmh3 <> '' THEN EXCLUDED.favicon_mmh3 ELSE asset_web_pages.favicon_mmh3 END,
    technologies = json_merge_distinct(asset_web_pages.technologies, EXCLUDED.technologies),
    last_status_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP`,
		assetID, serviceAsset, rawURL, hashString(rawURL), scheme, host, port, path,
		query, status, title, length, favicon, string(tech)); err != nil {
		return fmt.Errorf("upsert web page detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "web_page")
}

func writeAPIDetailTx(tx *sql.Tx, assetID, serviceAssetID int64, method, rawURL string, portFallback int,
	params []map[string]any, statusCode *int, contentLength *int64) error {
	u, _ := url.Parse(rawURL)
	scheme, host, path, query := "", "", "", ""
	port := portFallback
	if u != nil {
		scheme = u.Scheme
		host = u.Hostname()
		path = u.Path
		query = u.RawQuery
		port = urlPort(u, scheme, &portFallback)
	}
	pathTemplate := path
	if query != "" {
		pathTemplate += "?" + query
	}
	if pathTemplate == "" {
		pathTemplate = rawURL
	}
	paramsJSON, _ := json.Marshal(params)
	var serviceAsset any
	if serviceAssetID > 0 {
		serviceAsset = serviceAssetID
	}
	var status any
	if statusCode != nil {
		status = *statusCode
	}
	var length any
	if contentLength != nil {
		length = *contentLength
	}
	if _, err := tx.Exec(`
INSERT INTO asset_apis(asset_id, service_asset_id, method, scheme, host, port, url,
    path_template, path_sample, status_code, content_length, params)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
ON CONFLICT(asset_id) DO UPDATE SET
    service_asset_id = COALESCE(EXCLUDED.service_asset_id, asset_apis.service_asset_id),
    method = EXCLUDED.method,
    scheme = EXCLUDED.scheme,
    host = EXCLUDED.host,
    port = EXCLUDED.port,
    url = EXCLUDED.url,
    path_template = EXCLUDED.path_template,
    path_sample = EXCLUDED.path_sample,
    status_code = COALESCE(EXCLUDED.status_code, asset_apis.status_code),
    content_length = COALESCE(EXCLUDED.content_length, asset_apis.content_length),
    params = json_merge_params(asset_apis.params, EXCLUDED.params),
    updated_at = CURRENT_TIMESTAMP`,
		assetID, serviceAsset, method, scheme, host, port, rawURL, pathTemplate, path,
		status, length, string(paramsJSON)); err != nil {
		return fmt.Errorf("upsert api detail %d: %w", assetID, err)
	}
	return setAssetDetailKindTx(tx, assetID, "api")
}

// refreshAccessPathCountsTx refreshes the access_path_count projection for both
// endpoints of one path.
func refreshAccessPathCountsTx(tx *sql.Tx, pathID int64) error {
	var entry, target sql.NullInt64
	if err := tx.QueryRow(`SELECT entry_asset_id, target_asset_id FROM asset_access_paths WHERE id = ?1`, pathID).Scan(&entry, &target); err != nil {
		return err
	}
	if entry.Valid {
		if err := refreshAssetOpsCountsTx(tx, entry.Int64); err != nil {
			return err
		}
	}
	if target.Valid && target.Int64 != entry.Int64 {
		if err := refreshAssetOpsCountsTx(tx, target.Int64); err != nil {
			return err
		}
	}
	return nil
}

// refreshAssetOpsCountsTx rebuilds the ops projection columns after a write.
func refreshAssetOpsCountsTx(tx *sql.Tx, assetID int64) error {
	if assetID <= 0 {
		return nil
	}
	_, err := tx.Exec(`
UPDATE assets SET
    privilege_count = (SELECT count(*) FROM asset_privileges WHERE asset_id = ?1 AND status = 'active'),
    foothold_count = (SELECT count(*) FROM asset_footholds WHERE asset_id = ?1 AND status = 'active'),
    access_path_count = (SELECT count(*) FROM asset_access_paths WHERE entry_asset_id = ?1 OR target_asset_id = ?1)
WHERE id = ?1`, assetID)
	return err
}
