package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// AssetModelMigrationState is one row of the asset model v2 migration ledger.
// Each phase gets its own row so a resumed startup can continue from the last
// committed batch without replaying earlier phases.
type AssetModelMigrationState struct {
	Phase     string `json:"phase"`
	Batch     int    `json:"batch"`
	LastID    int64  `json:"last_id"`
	StartedAt string `json:"started_at"`
	UpdatedAt string `json:"updated_at"`
}

const assetModelMigrationPending = "pending"

// ensureAssetModelV2 creates the migration ledger. It is intentionally limited
// to bookkeeping here; detail/satellite tables are added by later tasks so each
// migration step stays reviewable and idempotent.
func ensureAssetModelV2(ctx context.Context, e schemaQueryExecer) error {
	_, err := e.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS asset_model_migration (
    phase      TEXT PRIMARY KEY,
    batch      INTEGER NOT NULL DEFAULT 0,
    last_id    INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`)
	if err != nil {
		return fmt.Errorf("create asset_model_migration: %w", err)
	}
	return nil
}

// AssetModelState returns the latest migration phase row. An empty ledger means
// the migration has not started; callers see "pending" rather than an error.
func (d *DB) AssetModelState(ctx context.Context) (*AssetModelMigrationState, error) {
	var s AssetModelMigrationState
	err := d.QueryRowContext(ctx, `
SELECT phase, batch, last_id, started_at, updated_at
FROM asset_model_migration
ORDER BY updated_at DESC, rowid DESC
LIMIT 1`).Scan(&s.Phase, &s.Batch, &s.LastID, &s.StartedAt, &s.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return &AssetModelMigrationState{Phase: assetModelMigrationPending}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read asset model migration state: %w", err)
	}
	return &s, nil
}

// AssetModelPhase returns just the latest phase name.
func (d *DB) AssetModelPhase(ctx context.Context) (string, error) {
	s, err := d.AssetModelState(ctx)
	if err != nil {
		return "", err
	}
	return s.Phase, nil
}

// MarkAssetModelPhase records a completed batch for a phase. Re-running the
// same phase updates its cursor in place; a new phase inserts a new row.
func (d *DB) MarkAssetModelPhase(ctx context.Context, phase string, batch int, lastID int64) error {
	if phase == "" {
		return fmt.Errorf("asset model phase is required")
	}
	if batch < 0 || lastID < 0 {
		return fmt.Errorf("asset model cursor must be non-negative (batch=%d last_id=%d)", batch, lastID)
	}
	if _, err := d.ExecContext(ctx, `
INSERT INTO asset_model_migration(phase, batch, last_id)
VALUES (?1, ?2, ?3)
ON CONFLICT(phase) DO UPDATE SET
    batch = EXCLUDED.batch,
    last_id = EXCLUDED.last_id,
    updated_at = CURRENT_TIMESTAMP`,
		phase, batch, lastID,
	); err != nil {
		return fmt.Errorf("mark asset model phase %q: %w", phase, err)
	}
	return nil
}
