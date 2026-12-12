package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
)

// AssetStatusInput is the current online/activity state for one asset.
type AssetStatusInput struct {
	AssetID             int64
	OnlineStatus        string
	ActivityLevel       string
	ActivityScore       float64
	ActivityWindowDays  int
	CheckMethod         string
	ResponseTimeMS      int
	ConsecutiveFailures int
	LastOnlineAt        string
	LastOfflineAt       string
	LastCheckedAt       string
	Detail              map[string]any
	Source              string // event source; empty defaults to manual
}

// AssetStatusEvent is one persisted status/activity transition.
type AssetStatusEvent struct {
	ID        int64          `json:"id"`
	AssetID   int64          `json:"asset_id"`
	EventType string         `json:"event_type"`
	OldValue  map[string]any `json:"old_value,omitempty"`
	NewValue  map[string]any `json:"new_value,omitempty"`
	Source    string         `json:"source,omitempty"`
	CheckedAt string         `json:"checked_at,omitempty"`
	Detail    map[string]any `json:"detail,omitempty"`
	CreatedAt string         `json:"created_at,omitempty"`
}

// AssetStatusEventInput is one status/activity transition.
type AssetStatusEventInput struct {
	AssetID   int64
	EventType string
	OldValue  map[string]any
	NewValue  map[string]any
	Source    string
	CheckedAt string
	Detail    map[string]any
}

// UpsertAssetStatus writes the current status and mirrors the hot projection
// columns on assets. New rows are created on first observation; existing rows
// are updated in place.
func (s *AssetStore) UpsertAssetStatus(in AssetStatusInput) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if in.AssetID <= 0 {
		return fmt.Errorf("asset id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := upsertAssetStatusTx(tx, in); err != nil {
		return err
	}
	return tx.Commit()
}

// RecordAssetStatusEvent appends one status transition.
func (s *AssetStore) RecordAssetStatusEvent(in AssetStatusEventInput) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if in.AssetID <= 0 {
		return fmt.Errorf("asset id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := insertAssetStatusEventTx(tx, in); err != nil {
		return err
	}
	return tx.Commit()
}

// SetAssetStatus updates the full status snapshot and appends one event. It is
// the API-facing write; probe and annotation use the narrower projection helper.
func (s *AssetStore) SetAssetStatus(in AssetStatusInput) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if in.AssetID <= 0 {
		return fmt.Errorf("asset id is required")
	}
	switch in.OnlineStatus {
	case "", "online", "offline", "unknown":
	default:
		return fmt.Errorf("online_status 只接受 online|offline|unknown,收到 %q", in.OnlineStatus)
	}
	switch in.ActivityLevel {
	case "", "high", "medium", "low", "unknown":
	default:
		return fmt.Errorf("activity_level 只接受 high|medium|low|unknown,收到 %q", in.ActivityLevel)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	var oldOnline, oldActivity string
	var oldScore float64
	err = tx.QueryRow(`SELECT online_status, activity_level, activity_score FROM asset_status WHERE asset_id = ?1`, in.AssetID).
		Scan(&oldOnline, &oldActivity, &oldScore)
	if err == sql.ErrNoRows {
		oldOnline, oldActivity = "unknown", "unknown"
	} else if err != nil {
		return err
	}
	if err := upsertAssetStatusTx(tx, in); err != nil {
		return err
	}
	source := defaultString(in.Source, "manual")
	if err := insertAssetStatusEventTx(tx, AssetStatusEventInput{
		AssetID:   in.AssetID,
		EventType: "status_updated",
		OldValue: map[string]any{
			"online_status":  oldOnline,
			"activity_level": oldActivity,
			"activity_score": oldScore,
		},
		NewValue: map[string]any{
			"online_status":  defaultString(in.OnlineStatus, "unknown"),
			"activity_level": defaultString(in.ActivityLevel, "unknown"),
			"activity_score": in.ActivityScore,
		},
		Source:    source,
		CheckedAt: in.LastCheckedAt,
		Detail:    in.Detail,
	}); err != nil {
		return err
	}
	return tx.Commit()
}

// ListAssetStatusEvents returns newest-first status history.
func (s *AssetStore) ListAssetStatusEvents(assetID int64, limit int) ([]AssetStatusEvent, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	if limit <= 0 {
		limit = 100
	} else if limit > 500 {
		limit = 500
	}
	rows, err := s.db.Query(`
SELECT id, asset_id, event_type, old_value, new_value, source, checked_at, detail, created_at
FROM asset_status_events
WHERE asset_id = ?1
ORDER BY checked_at DESC, id DESC
LIMIT ?2`, assetID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetStatusEvent{}
	for rows.Next() {
		var e AssetStatusEvent
		var oldValue, newValue, detail string
		if err := rows.Scan(&e.ID, &e.AssetID, &e.EventType, &oldValue, &newValue,
			&e.Source, &e.CheckedAt, &detail, &e.CreatedAt); err != nil {
			return nil, err
		}
		e.OldValue = decodeJSONMap(oldValue)
		e.NewValue = decodeJSONMap(newValue)
		e.Detail = decodeJSONMap(detail)
		out = append(out, e)
	}
	return out, rows.Err()
}

func upsertAssetStatusTx(tx *sql.Tx, in AssetStatusInput) error {
	online := defaultString(in.OnlineStatus, "unknown")
	activity := defaultString(in.ActivityLevel, "unknown")
	window := in.ActivityWindowDays
	if window <= 0 {
		window = 30
	}
	detail := marshalObject(in.Detail)
	if _, err := tx.Exec(`
INSERT INTO asset_status(asset_id, online_status, activity_level, activity_score,
    activity_window_days, check_method, response_time_ms, consecutive_failures,
    last_online_at, last_offline_at, last_checked_at, detail)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
ON CONFLICT(asset_id) DO UPDATE SET
    online_status = EXCLUDED.online_status,
    activity_level = EXCLUDED.activity_level,
    activity_score = EXCLUDED.activity_score,
    activity_window_days = EXCLUDED.activity_window_days,
    check_method = EXCLUDED.check_method,
    response_time_ms = EXCLUDED.response_time_ms,
    consecutive_failures = EXCLUDED.consecutive_failures,
    last_online_at = COALESCE(EXCLUDED.last_online_at, asset_status.last_online_at),
    last_offline_at = COALESCE(EXCLUDED.last_offline_at, asset_status.last_offline_at),
    last_checked_at = COALESCE(EXCLUDED.last_checked_at, asset_status.last_checked_at),
    detail = EXCLUDED.detail,
    updated_at = CURRENT_TIMESTAMP`,
		in.AssetID, online, activity, in.ActivityScore, window, in.CheckMethod,
		in.ResponseTimeMS, in.ConsecutiveFailures,
		nilIfEmpty(in.LastOnlineAt), nilIfEmpty(in.LastOfflineAt), nilIfEmpty(in.LastCheckedAt),
		detail); err != nil {
		return fmt.Errorf("upsert asset status %d: %w", in.AssetID, err)
	}
	if _, err := tx.Exec(`UPDATE assets SET online_status=?1, activity_level=?2, activity_score=?3 WHERE id=?4`,
		online, activity, in.ActivityScore, in.AssetID); err != nil {
		return fmt.Errorf("update asset status projection %d: %w", in.AssetID, err)
	}
	return nil
}

// insertAssetStatusIfMissingTx is the backfill variant: it never overwrites a
// status row that a live probe or an agent has already written.
func insertAssetStatusIfMissingTx(tx *sql.Tx, in AssetStatusInput) (bool, error) {
	var n int
	if err := tx.QueryRow(`SELECT count(*) FROM asset_status WHERE asset_id=?1`, in.AssetID).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return false, nil
	}
	if err := upsertAssetStatusTx(tx, in); err != nil {
		return false, err
	}
	return true, nil
}

func insertAssetStatusEventTx(tx *sql.Tx, in AssetStatusEventInput) error {
	if _, err := tx.Exec(`
INSERT INTO asset_status_events(asset_id, event_type, old_value, new_value, source, checked_at, detail)
VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(?6, CURRENT_TIMESTAMP), ?7)`,
		in.AssetID, in.EventType, marshalObject(in.OldValue), marshalObject(in.NewValue),
		in.Source, nilIfEmpty(in.CheckedAt), marshalObject(in.Detail)); err != nil {
		return fmt.Errorf("insert asset status event %d: %w", in.AssetID, err)
	}
	return nil
}

// applyAssetOnlineStatusTx writes one online/offline observation without
// clobbering the independently computed activity level. It records a status
// event only when the effective online status changes.
func applyAssetOnlineStatusTx(tx *sql.Tx, assetID int64, online, source, method string, responseMS int, checkedAt string) error {
	if online != "online" && online != "offline" && online != "unknown" {
		return fmt.Errorf("online_status 只接受 online|offline|unknown,收到 %q", online)
	}
	var old string
	err := tx.QueryRow(`SELECT online_status FROM asset_status WHERE asset_id = ?1`, assetID).Scan(&old)
	if err == sql.ErrNoRows {
		old = "unknown"
	} else if err != nil {
		return err
	}
	if _, err := tx.Exec(`
INSERT INTO asset_status(asset_id, online_status, check_method, response_time_ms,
    last_checked_at, last_online_at, last_offline_at)
VALUES (?1, ?2, ?3, ?4, COALESCE(?5, CURRENT_TIMESTAMP),
    CASE WHEN ?2='online' THEN COALESCE(?5, CURRENT_TIMESTAMP) ELSE NULL END,
    CASE WHEN ?2='offline' THEN COALESCE(?5, CURRENT_TIMESTAMP) ELSE NULL END)
ON CONFLICT(asset_id) DO UPDATE SET
    online_status = EXCLUDED.online_status,
    check_method = CASE WHEN EXCLUDED.check_method <> '' THEN EXCLUDED.check_method ELSE asset_status.check_method END,
    response_time_ms = CASE WHEN EXCLUDED.response_time_ms > 0 THEN EXCLUDED.response_time_ms ELSE asset_status.response_time_ms END,
    last_checked_at = EXCLUDED.last_checked_at,
    last_online_at = COALESCE(EXCLUDED.last_online_at, asset_status.last_online_at),
    last_offline_at = COALESCE(EXCLUDED.last_offline_at, asset_status.last_offline_at),
    updated_at = CURRENT_TIMESTAMP`,
		assetID, online, method, responseMS, nilIfEmpty(checkedAt)); err != nil {
		return fmt.Errorf("apply online status %d: %w", assetID, err)
	}
	if _, err := tx.Exec(`UPDATE assets SET online_status = ?1 WHERE id = ?2`, online, assetID); err != nil {
		return fmt.Errorf("update online projection %d: %w", assetID, err)
	}
	if old == online {
		return nil
	}
	return insertAssetStatusEventTx(tx, AssetStatusEventInput{
		AssetID:   assetID,
		EventType: "status_changed",
		OldValue:  map[string]any{"online_status": old},
		NewValue:  map[string]any{"online_status": online},
		Source:    source,
		CheckedAt: checkedAt,
	})
}

func marshalObject(v map[string]any) string {
	if v == nil {
		return "{}"
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(raw)
}

func defaultString(v, fallback string) string {
	if v == "" {
		return fallback
	}
	return v
}

func nilIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
