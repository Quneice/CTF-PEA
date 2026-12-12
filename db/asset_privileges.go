package db

import (
	"database/sql"
	"fmt"
)

// AssetPrivilegeInput is one obtained privilege on an asset or domain.
type AssetPrivilegeInput struct {
	CompanyID               int64
	TaskID                  int64
	CredentialID            int64
	AssetID                 int64
	TargetScope             string
	DomainName              string
	Account                 string
	PrivilegeLevel          string
	AccessMethod            string
	ObtainedViaFindingID    int64
	ObtainedViaAccessPathID int64
	Status                  string
	ObtainedAt              string
	LastVerifiedAt          string
	ExpiresAt               string
	Evidence                string
	Notes                   string
}

func (s *AssetStore) UpsertAssetPrivilege(in AssetPrivilegeInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertAssetPrivilegeTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertAssetPrivilegeTx(tx *sql.Tx, in AssetPrivilegeInput) (int64, bool, error) {
	if in.TaskID <= 0 {
		return 0, false, fmt.Errorf("task id is required")
	}
	scope := defaultString(in.TargetScope, "host")
	level := defaultString(in.PrivilegeLevel, "user")
	status := defaultString(in.Status, "active")
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_privileges
WHERE task_id=?1 AND COALESCE(asset_id,0)=?2 AND COALESCE(account,'')=?3
  AND privilege_level=?4
LIMIT 1`, in.TaskID, in.AssetID, in.Account, level).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_privileges
SET status=?1,
    last_verified_at=COALESCE(?2, last_verified_at),
    evidence=CASE WHEN ?3 <> '{}' THEN ?3 ELSE evidence END,
    notes=COALESCE(NULLIF(?4,''), notes),
    updated_at=CURRENT_TIMESTAMP
WHERE id=?5`, status, nilIfEmpty(in.LastVerifiedAt), defaultString(in.Evidence, "{}"), in.Notes, id); err != nil {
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
INSERT INTO asset_privileges(company_id, task_id, credential_id, asset_id, target_scope,
    domain_name, account, privilege_level, access_method, obtained_via_finding_id,
    obtained_via_access_path_id, status, obtained_at, last_verified_at, expires_at, evidence, notes)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
    COALESCE(?13, CURRENT_TIMESTAMP), ?14, ?15, ?16, ?17)
RETURNING id`,
		nullableAssetID(in.CompanyID), in.TaskID, nullableAssetID(in.CredentialID),
		nullableAssetID(in.AssetID), scope, in.DomainName, in.Account, level, in.AccessMethod,
		nullableAssetID(in.ObtainedViaFindingID), nullableAssetID(in.ObtainedViaAccessPathID),
		status, nilIfEmpty(in.ObtainedAt), nilIfEmpty(in.LastVerifiedAt), nilIfEmpty(in.ExpiresAt),
		defaultString(in.Evidence, "{}"), in.Notes,
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset privilege: %w", err)
	}
	if err := refreshAssetOpsCountsTx(tx, in.AssetID); err != nil {
		return 0, false, err
	}
	return id, true, nil
}
