package db

import (
	"database/sql"
	"fmt"
)

// DNSRecordInput is one current DNS observation for an asset owner.
type DNSRecordInput struct {
	AssetID           int64
	RecordType        string
	Value             string
	Priority          int
	TTL               int
	ResolvedIPAssetID int64
	Source            string
	FirstSeen         string
	LastSeen          string
}

// UpsertDNSRecord keeps one current row per (asset, type, value, priority).
// Re-observation updates last_seen instead of inserting a duplicate.
func (s *AssetStore) UpsertDNSRecord(in DNSRecordInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.AssetID <= 0 || in.RecordType == "" || in.Value == "" {
		return 0, fmt.Errorf("asset id, record type and value are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertDNSRecordTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertDNSRecordTx(tx *sql.Tx, in DNSRecordInput) (int64, bool, error) {
	if in.AssetID <= 0 || in.RecordType == "" || in.Value == "" {
		return 0, false, fmt.Errorf("asset id, record type and value are required")
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_dns_records
WHERE asset_id=?1 AND record_type=?2 AND value=?3 AND priority=?4 AND is_current=1
LIMIT 1`, in.AssetID, in.RecordType, in.Value, in.Priority).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_dns_records
SET last_seen = COALESCE(?1, last_seen)
WHERE id=?2`, nilIfEmpty(in.LastSeen), id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	var resolved any
	if in.ResolvedIPAssetID > 0 {
		resolved = in.ResolvedIPAssetID
	}
	if err := tx.QueryRow(`
INSERT INTO asset_dns_records(asset_id, record_type, value, priority, ttl,
    resolved_ip_asset_id, source, is_current, first_seen, last_seen)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1,
    COALESCE(?8, CURRENT_TIMESTAMP), COALESCE(?9, CURRENT_TIMESTAMP))
RETURNING id`,
		in.AssetID, in.RecordType, in.Value, in.Priority, in.TTL, resolved,
		in.Source, nilIfEmpty(in.FirstSeen), nilIfEmpty(in.LastSeen),
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert dns record %d/%s: %w", in.AssetID, in.RecordType, err)
	}
	return id, true, nil
}
