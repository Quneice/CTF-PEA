package db

import (
	"context"
	"database/sql"
	"sort"
	"strconv"
)

// Settings is a tiny key-value store for global app config the UI toggles at
// runtime (e.g. traffic_capture). Missing keys fall back to caller defaults.

// GetSetting returns the stored value and ok=false when the key is unset.
func (d *DB) GetSetting(key string) (value string, ok bool, err error) {
	err = d.QueryRow(`SELECT value FROM settings WHERE key=?1`, key).Scan(&value)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

// SetSetting upserts a setting value.
func (d *DB) SetSetting(key, value string) error {
	return d.SetSettingContext(context.Background(), key, value)
}

// SetSettingContext upserts a setting and respects cancellation or a deadline.
func (d *DB) SetSettingContext(ctx context.Context, key, value string) error {
	_, err := d.ExecContext(ctx, `
INSERT INTO settings(key, value) VALUES (?1, ?2)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, key, value)
	return err
}

// SetSettingsAtomic upserts several settings in one transaction. Keys are
// sorted so concurrent callers acquire row locks in a deterministic order.
func (d *DB) SetSettingsAtomic(ctx context.Context, values map[string]string) error {
	if len(values) == 0 {
		return nil
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // commit makes this a no-op
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if _, err := tx.ExecContext(ctx, `
INSERT INTO settings(key, value) VALUES (?1, ?2)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, key, values[key]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// taskCleanupApprovalKey scopes the one-shot cleanup approval to one task.
func taskCleanupApprovalKey(taskID int64) string {
	return "task_cleanup_approved:" + strconv.FormatInt(taskID, 10)
}

// SetTaskCleanupApproved grants/revokes the next cleanup intent of a task. The
// approval is consumed atomically by ConsumeTaskCleanupApproved.
func (d *DB) SetTaskCleanupApproved(taskID int64, approved bool) error {
	if taskID <= 0 {
		return nil
	}
	return d.SetSetting(taskCleanupApprovalKey(taskID), strconv.FormatBool(approved))
}

// ConsumeTaskCleanupApproved reads and deletes the task's approval in one
// transaction, so two concurrent cleanup intents cannot both pass the gate.
func (d *DB) ConsumeTaskCleanupApproved(taskID int64) (bool, error) {
	if taskID <= 0 {
		return false, nil
	}
	key := taskCleanupApprovalKey(taskID)
	tx, err := d.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback() //nolint:errcheck
	var value string
	err = tx.QueryRow(`SELECT value FROM settings WHERE key=?1`, key).Scan(&value)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(`DELETE FROM settings WHERE key=?1`, key); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return value == "true" || value == "1", nil
}

// InsertSettingIfAbsent 只在 key 尚未存在时写入，已存在则原样保留并返回 inserted=false。
// 给 auth.password_hash 这类"只允许首次设置"的键用：判定落在数据库的主键约束上，
// 调用方先 GetSetting 再写的那种检查就只是快速失败路径——读出错或并发撞车时，
// 已有的值也不会被 ON CONFLICT DO UPDATE 顺手覆盖掉。
func (d *DB) InsertSettingIfAbsent(key, value string) (inserted bool, err error) {
	res, err := d.Exec(`
INSERT INTO settings(key, value) VALUES (?1, ?2)
ON CONFLICT (key) DO NOTHING`, key, value)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// GetBool returns the boolean setting, or def when unset/unparseable.
func (d *DB) GetBool(key string, def bool) bool {
	v, ok, err := d.GetSetting(key)
	if err != nil || !ok {
		return def
	}
	return v == "true" || v == "1"
}

// SetBool stores a boolean setting as "true"/"false".
func (d *DB) SetBool(key string, val bool) error {
	if val {
		return d.SetSetting(key, "true")
	}
	return d.SetSetting(key, "false")
}
