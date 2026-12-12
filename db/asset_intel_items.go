package db

import (
	"database/sql"
	"fmt"
)

// AssetIntelItemInput is one structured intelligence item.
type AssetIntelItemInput struct {
	CompanyID       int64
	TaskID          int64
	IntelType       string
	Title           string
	Value           string
	NormalizedValue string
	Attributes      string
	Source          string
	SourceURL       string
	Confidence      float64
	Sensitivity     string
	RelatedAssetID  int64
	Status          string
	CollectedAt     string
	Sources         string
}

func (s *AssetStore) RecordAssetIntelItem(in AssetIntelItemInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.TaskID <= 0 && in.CompanyID <= 0 {
		return 0, fmt.Errorf("company id or task id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := recordAssetIntelItemTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func recordAssetIntelItemTx(tx *sql.Tx, in AssetIntelItemInput) (int64, bool, error) {
	intelType := defaultString(in.IntelType, "other")
	status := defaultString(in.Status, "new")
	confidence := in.Confidence
	if confidence <= 0 {
		confidence = 1
	}
	norm := in.NormalizedValue
	if norm == "" {
		norm = hashString(in.Title + "\x00" + in.Value)
	}
	var id int64
	var err error
	if in.TaskID > 0 {
		err = tx.QueryRow(`
SELECT id FROM asset_intel_items
WHERE task_id=?1 AND intel_type=?2 AND normalized_value=?3
LIMIT 1`, in.TaskID, intelType, norm).Scan(&id)
	} else {
		err = tx.QueryRow(`
SELECT id FROM asset_intel_items
WHERE COALESCE(company_id,0)=?1 AND COALESCE(task_id,0)=0 AND intel_type=?2 AND normalized_value=?3
LIMIT 1`, in.CompanyID, intelType, norm).Scan(&id)
	}
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_intel_items
SET status=?1, confidence=?2, sensitivity=?3, updated_at=CURRENT_TIMESTAMP
WHERE id=?4`, status, confidence, defaultString(in.Sensitivity, "medium"), id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	if err := tx.QueryRow(`
INSERT INTO asset_intel_items(company_id, task_id, intel_type, title, value,
    normalized_value, attributes, source, source_url, confidence, sensitivity,
    related_asset_id, status, collected_at, sources)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
RETURNING id`,
		nullableAssetID(in.CompanyID), nullableAssetID(in.TaskID), intelType, in.Title, in.Value,
		norm, defaultString(in.Attributes, "{}"), in.Source, in.SourceURL,
		confidence, defaultString(in.Sensitivity, "medium"), nullableAssetID(in.RelatedAssetID),
		status, nilIfEmpty(in.CollectedAt), defaultString(in.Sources, "[]"),
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset intel item: %w", err)
	}
	return id, true, nil
}
