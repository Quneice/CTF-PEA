package db

import (
	"database/sql"
	"fmt"
)

// AssetFootholdInput is one persistence/session foothold.
type AssetFootholdInput struct {
	CompanyID     int64
	TaskID        int64
	PrivilegeID   int64
	AssetID       int64
	Mechanism     string
	Name          string
	Location      string
	PayloadRef    string
	PayloadSHA256 string
	Details       string
	Status        string
	InstalledAt   string
	LastCheckinAt string
	RemovedAt     string
	CleanupSteps  string
	Evidence      string
	Notes         string
}

func (s *AssetStore) UpsertAssetFoothold(in AssetFootholdInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.TaskID <= 0 {
		return 0, fmt.Errorf("task id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertAssetFootholdTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertAssetFootholdTx(tx *sql.Tx, in AssetFootholdInput) (int64, bool, error) {
	mechanism := defaultString(in.Mechanism, "other")
	status := defaultString(in.Status, "active")
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_footholds
WHERE task_id=?1 AND COALESCE(asset_id,0)=?2 AND mechanism=?3
  AND COALESCE(name,'')=?4 AND COALESCE(location,'')=?5
LIMIT 1`, in.TaskID, in.AssetID, mechanism, in.Name, in.Location).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_footholds
SET status=?1,
    last_checkin_at=COALESCE(?2, last_checkin_at),
    removed_at=COALESCE(?3, removed_at),
    cleanup_steps=COALESCE(NULLIF(?4,''), cleanup_steps),
    details=CASE WHEN ?5 <> '{}' THEN ?5 ELSE details END,
    updated_at=CURRENT_TIMESTAMP
WHERE id=?6`, status, nilIfEmpty(in.LastCheckinAt), nilIfEmpty(in.RemovedAt),
			in.CleanupSteps, defaultString(in.Details, "{}"), id); err != nil {
			return 0, false, err
		}
		if err := refreshAssetOpsCountsTx(tx, in.AssetID); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	if err := tx.QueryRow(`
INSERT INTO asset_footholds(company_id, task_id, privilege_id, asset_id, mechanism,
    name, location, payload_ref, payload_sha256, details, status, installed_at,
    last_checkin_at, removed_at, cleanup_steps, evidence, notes)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
RETURNING id`,
		nullableAssetID(in.CompanyID), in.TaskID, nullableAssetID(in.PrivilegeID),
		nullableAssetID(in.AssetID), mechanism, in.Name, in.Location, in.PayloadRef,
		in.PayloadSHA256, defaultString(in.Details, "{}"), status,
		nilIfEmpty(in.InstalledAt), nilIfEmpty(in.LastCheckinAt), nilIfEmpty(in.RemovedAt),
		in.CleanupSteps, defaultString(in.Evidence, "{}"), in.Notes,
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset foothold: %w", err)
	}
	if err := refreshAssetOpsCountsTx(tx, in.AssetID); err != nil {
		return 0, false, err
	}
	return id, true, nil
}
