package db

import (
	"database/sql"
	"fmt"
)

// AssetRelationInput is one typed edge between two assets.
type AssetRelationInput struct {
	CompanyID    int64
	SrcAssetID   int64
	DstAssetID   int64
	RelationType string
	Confidence   float64
	Source       string
	Metadata     string
	FirstSeen    string
	LastSeen     string
}

func (s *AssetStore) LinkAssetRelation(in AssetRelationInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.SrcAssetID <= 0 || in.DstAssetID <= 0 || in.RelationType == "" {
		return 0, fmt.Errorf("source, destination and relation type are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := linkAssetRelationTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func linkAssetRelationTx(tx *sql.Tx, in AssetRelationInput) (int64, bool, error) {
	confidence := in.Confidence
	if confidence <= 0 {
		confidence = 1
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_relations
WHERE COALESCE(company_id,0)=?1 AND src_asset_id=?2 AND dst_asset_id=?3
  AND relation_type=?4 AND is_current=1
LIMIT 1`, in.CompanyID, in.SrcAssetID, in.DstAssetID, in.RelationType).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`
UPDATE asset_relations
SET last_seen=CURRENT_TIMESTAMP, confidence=?1, updated_at=CURRENT_TIMESTAMP
WHERE id=?2`, confidence, id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	if err := tx.QueryRow(`
INSERT INTO asset_relations(company_id, src_asset_id, dst_asset_id, relation_type,
    confidence, source, metadata, is_current, first_seen, last_seen)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1,
    COALESCE(?8, CURRENT_TIMESTAMP), COALESCE(?9, CURRENT_TIMESTAMP))
RETURNING id`,
		nullableAssetID(in.CompanyID), in.SrcAssetID, in.DstAssetID, in.RelationType,
		confidence, in.Source, defaultString(in.Metadata, "{}"),
		nilIfEmpty(in.FirstSeen), nilIfEmpty(in.LastSeen),
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert asset relation: %w", err)
	}
	return id, true, nil
}
