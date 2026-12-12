package db

import (
	"database/sql"
	"fmt"
)

// AssetAccessPathInput is one cross-boundary or lateral access path.
type AssetAccessPathInput struct {
	CompanyID             int64
	TaskID                int64
	ParentPathID          int64
	Name                  string
	PathType              string
	Direction             string
	EntryAssetID          int64
	EntryZoneID           int64
	TargetAssetID         int64
	TargetZoneID          int64
	SourceNetworkPosition string
	TargetNetworkPosition string
	Status                string
	Availability          string
	CredentialID          int64
	VulnerabilityID       int64
	PivotID               int64
	FirstUsedAt           string
	LastUsedAt            string
	Evidence              string
	Notes                 string
}

func (s *AssetStore) UpsertAssetAccessPath(in AssetAccessPathInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertAssetAccessPathTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertAssetAccessPathTx(tx *sql.Tx, in AssetAccessPathInput) (int64, bool, error) {
	if in.TaskID <= 0 {
		return 0, false, fmt.Errorf("task id is required")
	}
	pathType := defaultString(in.PathType, "other")
	direction := defaultString(in.Direction, "external_to_internal")
	status := defaultString(in.Status, "planned")
	availability := defaultString(in.Availability, "unknown")
	name := defaultString(in.Name, "access path")

	var (
		id  int64
		err error
	)
	if in.PivotID > 0 {
		err = tx.QueryRow(`SELECT id FROM asset_access_paths WHERE task_id=?1 AND pivot_id=?2 LIMIT 1`, in.TaskID, in.PivotID).Scan(&id)
	} else {
		err = tx.QueryRow(`SELECT id FROM asset_access_paths WHERE task_id=?1 AND name=?2 AND path_type=?3 AND direction=?4 LIMIT 1`,
			in.TaskID, name, pathType, direction).Scan(&id)
	}
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_access_paths
SET status=?1,
    availability=?2,
    last_used_at=COALESCE(?3, last_used_at),
    evidence=CASE WHEN ?4 <> '{}' THEN ?4 ELSE evidence END,
    notes=COALESCE(NULLIF(?5,''), notes),
    updated_at=CURRENT_TIMESTAMP
WHERE id=?6`, status, availability, nilIfEmpty(in.LastUsedAt), defaultString(in.Evidence, "{}"), in.Notes, id); err != nil {
			return 0, false, err
		}
		if err := refreshAccessPathCountsTx(tx, id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	var parent, entry, target, credential, vulnerability, pivot any
	if in.ParentPathID > 0 {
		parent = in.ParentPathID
	}
	if in.EntryAssetID > 0 {
		entry = in.EntryAssetID
	}
	if in.TargetAssetID > 0 {
		target = in.TargetAssetID
	}
	entryZone := in.EntryZoneID
	targetZone := in.TargetZoneID
	if in.CredentialID > 0 {
		credential = in.CredentialID
	}
	if in.VulnerabilityID > 0 {
		vulnerability = in.VulnerabilityID
	}
	if in.PivotID > 0 {
		pivot = in.PivotID
	}
	if err := tx.QueryRow(`
INSERT INTO asset_access_paths(company_id, task_id, parent_path_id, name, path_type,
    direction, entry_asset_id, entry_zone_id, target_asset_id, target_zone_id,
    source_network_position, target_network_position, status, availability,
    credential_id, vulnerability_id, pivot_id, first_used_at, last_used_at, evidence, notes)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
    ?15, ?16, ?17, ?18, ?19, ?20, ?21)
RETURNING id`,
		nullableAssetID(in.CompanyID), in.TaskID, parent, name, pathType, direction,
		entry, entryZone, target, targetZone,
		defaultString(in.SourceNetworkPosition, "unknown"), defaultString(in.TargetNetworkPosition, "unknown"),
		status, availability, credential, vulnerability, pivot,
		nilIfEmpty(in.FirstUsedAt), nilIfEmpty(in.LastUsedAt),
		defaultString(in.Evidence, "{}"), in.Notes,
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset access path: %w", err)
	}
	if err := refreshAccessPathCountsTx(tx, id); err != nil {
		return 0, false, err
	}
	return id, true, nil
}

func (s *AssetStore) UpdateAssetAccessPathStatus(id int64, status, availability, reason, source string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if id <= 0 {
		return fmt.Errorf("access path id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck

	var oldStatus, oldAvailability string
	if err := tx.QueryRow(`SELECT status, availability FROM asset_access_paths WHERE id=?1`, id).Scan(&oldStatus, &oldAvailability); err != nil {
		return err
	}
	status = defaultString(status, oldStatus)
	availability = defaultString(availability, oldAvailability)
	failureReason := ""
	if status == "failed" || status == "unstable" || availability == "unavailable" {
		failureReason = reason
	}
	if _, err := tx.Exec(`
UPDATE asset_access_paths
SET status=?1,
    availability=?2,
    failure_reason=?3,
    last_verified_at=CURRENT_TIMESTAMP,
    last_success_at=CASE WHEN ?1 IN ('available','in_use') AND ?2='available' THEN CURRENT_TIMESTAMP ELSE last_success_at END,
    last_failure_at=CASE WHEN ?1 IN ('failed','unstable') OR ?2='unavailable' THEN CURRENT_TIMESTAMP ELSE last_failure_at END,
    success_count=success_count + CASE WHEN ?1 IN ('available','in_use') AND ?2='available' THEN 1 ELSE 0 END,
    failure_count=failure_count + CASE WHEN ?1 IN ('failed','unstable') OR ?2='unavailable' THEN 1 ELSE 0 END,
    updated_at=CURRENT_TIMESTAMP
WHERE id=?4`, status, availability, failureReason, id); err != nil {
		return err
	}
	if _, err := tx.Exec(`
INSERT INTO asset_access_path_events(access_path_id, task_id, event_type, old_value, new_value, reason, source)
SELECT ?1, task_id, 'status_changed', ?2, ?3, ?4, ?5
FROM asset_access_paths WHERE id=?1`,
		id, marshalObject(map[string]any{"status": oldStatus, "availability": oldAvailability}),
		marshalObject(map[string]any{"status": status, "availability": availability}),
		reason, source,
	); err != nil {
		return err
	}
	if err := refreshAccessPathCountsTx(tx, id); err != nil {
		return err
	}
	return tx.Commit()
}
