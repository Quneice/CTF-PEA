package db

import (
	"database/sql"
	"fmt"
)

// AssetCredentialInput is one reusable credential in the organization vault.
// secret_value is stored as provided (the product intentionally keeps it
// readable for manual testing); secret_fingerprint is used for dedup.
type AssetCredentialInput struct {
	CompanyID         int64
	FirstTaskID       int64
	CredentialType    string
	Account           string
	Domain            string
	SecretValue       string
	SecretExtra       string
	SecretFingerprint string
	StorageMode       string
	TargetAssetID     int64
	Source            string
	SourceAssetID     int64
	Status            string
	Notes             string
}

// AssetCredentialUsageInput records a credential use on an asset.
type AssetCredentialUsageInput struct {
	CompanyID      int64
	TaskID         int64
	CredentialID   int64
	AssetID        int64
	ServiceAssetID int64
	UseMethod      string
	Result         string
	UsedAt         string
	Notes          string
}

func (s *AssetStore) UpsertAssetCredential(in AssetCredentialInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertAssetCredentialTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertAssetCredentialTx(tx *sql.Tx, in AssetCredentialInput) (int64, bool, error) {
	credType := defaultString(in.CredentialType, "other")
	storage := defaultString(in.StorageMode, "plaintext")
	status := defaultString(in.Status, "unknown")
	fingerprint := in.SecretFingerprint
	if fingerprint == "" && in.SecretValue != "" {
		fingerprint = hashString(in.SecretValue)
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_credentials
WHERE COALESCE(company_id,0)=?1 AND account=?2 AND domain=?3
  AND secret_fingerprint=?4 AND deleted_at IS NULL
LIMIT 1`, in.CompanyID, in.Account, in.Domain, fingerprint).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_credentials
SET last_seen_at=CURRENT_TIMESTAMP,
    status=?1,
    source=COALESCE(NULLIF(source,''), ?2),
    secret_extra=CASE WHEN ?3 <> '{}' THEN ?3 ELSE secret_extra END
WHERE id=?4`, status, in.Source, defaultString(in.SecretExtra, "{}"), id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	var company, firstTask, target, sourceAsset any
	if in.CompanyID > 0 {
		company = in.CompanyID
	}
	if in.FirstTaskID > 0 {
		firstTask = in.FirstTaskID
	}
	if in.TargetAssetID > 0 {
		target = in.TargetAssetID
	}
	if in.SourceAssetID > 0 {
		sourceAsset = in.SourceAssetID
	}
	if err := tx.QueryRow(`
INSERT INTO asset_credentials(company_id, first_task_id, credential_type, account, domain,
    secret_value, secret_extra, secret_fingerprint, storage_mode, target_asset_id,
    source, source_asset_id, status, notes)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
RETURNING id`,
		company, firstTask, credType, in.Account, in.Domain, in.SecretValue,
		defaultString(in.SecretExtra, "{}"), fingerprint, storage, target,
		in.Source, sourceAsset, status, in.Notes,
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset credential: %w", err)
	}
	return id, true, nil
}

func (s *AssetStore) RecordAssetCredentialUsage(in AssetCredentialUsageInput) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if in.CredentialID <= 0 {
		return fmt.Errorf("credential id is required")
	}
	_, err := s.db.Exec(`
INSERT INTO asset_credential_usages(company_id, task_id, credential_id, asset_id,
    service_asset_id, use_method, result, used_at, notes)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, CURRENT_TIMESTAMP), ?9)`,
		nullableAssetID(in.CompanyID), nullableAssetID(in.TaskID), in.CredentialID,
		nullableAssetID(in.AssetID), nullableAssetID(in.ServiceAssetID),
		defaultString(in.UseMethod, "login"), defaultString(in.Result, "unknown"),
		nilIfEmpty(in.UsedAt), in.Notes)
	if err != nil {
		return fmt.Errorf("insert credential usage: %w", err)
	}
	return nil
}

func nullableAssetID(id int64) any {
	if id > 0 {
		return id
	}
	return nil
}
