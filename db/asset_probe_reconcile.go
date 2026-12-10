package db

import (
	"database/sql"
	"fmt"
	"net"
)

// Probe results arrive per asset, but liveness is hierarchical: a service that
// answers proves its IP/subdomain/root is reachable even when that host's own
// shallow probe (TCP/DNS) failed. These helpers reconcile host assets after
// every probe write so the tree can never show an offline target whose child
// service is online.
//
// The rule is evidence based and order independent:
//   - any online service/endpoint/app under the host => host online;
//   - otherwise the host follows its own last probe result (extra.probe.status);
//   - a host that was only online because of a child falls back to unknown when
//     the last online child disappears and the host has no probe evidence.
//
// The legacy assets.asset_status column is mirrored so both the old "存活" and
// the new "在线状态" filters agree.

type probeAssetIdentity struct {
	AssetType  string
	IP         string
	Domain     string
	RootDomain string
	URL        string
	Port       int
	Host       string
}

func loadProbeIdentityTx(tx *sql.Tx, assetID int64) (*probeAssetIdentity, error) {
	a := &probeAssetIdentity{}
	err := tx.QueryRow(`SELECT type, COALESCE(ip,''), COALESCE(domain,''), COALESCE(root_domain,''),
       COALESCE(url,''), COALESCE(port,0)
FROM assets WHERE id=?1`, assetID).
		Scan(&a.AssetType, &a.IP, &a.Domain, &a.RootDomain, &a.URL, &a.Port)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	host := a.Domain
	if host == "" && a.URL != "" {
		if h, p, _ := parseURL(normalizeURL(a.URL)); h != "" {
			host = h
			if a.Port == 0 {
				a.Port = p
			}
		}
	}
	if host == "" {
		host = a.IP
	}
	a.Host = DomainKey(host)
	a.RootDomain = DomainKey(a.RootDomain)
	if a.RootDomain == "" && a.Host != "" && net.ParseIP(a.Host) == nil {
		if root, _ := RootDomain(a.Host); root != "" {
			a.RootDomain = root
		}
	}
	return a, nil
}

// probeAffectedHostIDsTx lists the host assets whose status depends on the
// probed asset: the asset itself when it is a host, plus every IP/subdomain/
// root that contains it.
func probeAffectedHostIDsTx(tx *sql.Tx, assetID int64) ([]int64, error) {
	ident, err := loadProbeIdentityTx(tx, assetID)
	if err != nil || ident == nil {
		return nil, err
	}
	ids := map[int64]bool{}
	add := func(query string, arg string) error {
		if arg == "" {
			return nil
		}
		rows, err := tx.Query(query, arg)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids[id] = true
		}
		return rows.Err()
	}
	if ident.Host != "" {
		if net.ParseIP(ident.Host) != nil {
			if err := add(`SELECT id FROM assets WHERE type='ip' AND ip=?1`, ident.Host); err != nil {
				return nil, err
			}
		} else {
			if err := add(`SELECT id FROM assets WHERE type='subdomain' AND domain=?1`, ident.Host); err != nil {
				return nil, err
			}
			if err := add(`SELECT id FROM assets WHERE type='root_domain' AND domain=?1`, ident.RootDomain); err != nil {
				return nil, err
			}
		}
	}
	if ip := DomainKey(ident.IP); ip != "" && net.ParseIP(ip) != nil {
		if err := add(`SELECT id FROM assets WHERE type='ip' AND ip=?1`, ip); err != nil {
			return nil, err
		}
	}
	if ident.AssetType == "ip" || ident.AssetType == "subdomain" || ident.AssetType == "root_domain" {
		ids[assetID] = true
	}
	out := make([]int64, 0, len(ids))
	for id := range ids {
		out = append(out, id)
	}
	return out, nil
}

// ReconcileProbeHosts re-derives the online status of every host asset from
// its children and its own probe evidence. Startup calls it to repair rows
// written before the hierarchy rule existed, without waiting for a re-probe.
func (s *AssetStore) ReconcileProbeHosts() (int, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	rows, err := s.db.Query(`SELECT id FROM assets WHERE type IN ('ip','subdomain','root_domain')`)
	if err != nil {
		return 0, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()
	if len(ids) == 0 {
		return 0, nil
	}
	apply := func(tx *sql.Tx) error {
		for _, id := range ids {
			if err := reconcileProbeHostTx(tx, id, ""); err != nil {
				return err
			}
		}
		return nil
	}
	if s.tx != nil {
		return len(ids), apply(s.tx)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := apply(tx); err != nil {
		return 0, err
	}
	return len(ids), tx.Commit()
}

// reconcileProbeHostsTx re-derives every host affected by one probe write.
func reconcileProbeHostsTx(tx *sql.Tx, assetID int64, checkedAt string) error {
	ids, err := probeAffectedHostIDsTx(tx, assetID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := reconcileProbeHostTx(tx, id, checkedAt); err != nil {
			return err
		}
	}
	return nil
}

// reconcileProbeHostTx applies the hierarchy rule to a single host asset.
func reconcileProbeHostTx(tx *sql.Tx, hostID int64, checkedAt string) error {
	var typ, ident, online, method, ownProbe string
	err := tx.QueryRow(`SELECT a.type,
       CASE WHEN a.type='ip' THEN COALESCE(a.ip,'') ELSE COALESCE(a.domain,'') END,
       COALESCE(a.online_status,'unknown'),
       COALESCE(s.check_method,''),
       CASE WHEN json_valid(COALESCE(NULLIF(a.extra,''),'{}'))
            THEN COALESCE(json_extract(COALESCE(NULLIF(a.extra,''),'{}'),'$.probe.status'),'')
            ELSE '' END
FROM assets a LEFT JOIN asset_status s ON s.asset_id = a.id
WHERE a.id=?1`, hostID).
		Scan(&typ, &ident, &online, &method, &ownProbe)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	ident = DomainKey(ident)
	if ident == "" {
		return nil
	}
	var childQuery string
	switch typ {
	case "ip":
		childQuery = `SELECT EXISTS(SELECT 1 FROM assets
WHERE id<>?1 AND type IN ('service','endpoint','app') AND online_status='online'
  AND (ip=?2 OR domain=?2))`
	case "subdomain":
		childQuery = `SELECT EXISTS(SELECT 1 FROM assets
WHERE id<>?1 AND type IN ('service','endpoint','app') AND online_status='online'
  AND domain=?2)`
	case "root_domain":
		childQuery = `SELECT EXISTS(SELECT 1 FROM assets
WHERE id<>?1 AND type IN ('service','endpoint','app') AND online_status='online'
  AND (root_domain=?2 OR domain=?2))`
	default:
		return nil
	}
	var hasOnlineChild bool
	if err := tx.QueryRow(childQuery, hostID, ident).Scan(&hasOnlineChild); err != nil {
		return err
	}
	desired := ""
	derived := false
	if hasOnlineChild {
		desired = "online"
		derived = true
	} else {
		switch ownProbe {
		case "alive":
			desired = "online"
		case "offline":
			desired = "offline"
		default:
			if method == "child" {
				desired = "unknown"
			}
		}
	}
	if desired == "" {
		return nil
	}
	methodOut := ""
	if derived {
		methodOut = "child"
	}
	if err := applyAssetOnlineStatusTx(tx, hostID, desired, "probe", methodOut, 0, checkedAt); err != nil {
		return err
	}
	// assets.asset_status is NOT NULL; for "unknown" keep the previous legacy
	// value rather than nulling it. The new online_status column carries the
	// unknown state for the UI.
	switch desired {
	case "online":
		_, err = tx.Exec(`UPDATE assets SET asset_status='alive' WHERE id=?1`, hostID)
	case "offline":
		_, err = tx.Exec(`UPDATE assets SET asset_status='offline' WHERE id=?1`, hostID)
	}
	return err
}
