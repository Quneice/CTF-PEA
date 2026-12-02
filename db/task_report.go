// task_report.go —— 任务级渗透测试报告的存储（task_reports 表）。
// 任务进入终态后由 server 层异步生成并落库；同一任务重复生成时整行覆盖，
// updated_at 随之前进。任务硬删由外键级联清理。
package db

import (
	"database/sql"
	"errors"
	"time"
)

// TaskReport 是 task_reports 表的一行。GetTaskReport 无记录时返回 (nil, nil)。
type TaskReport struct {
	TaskID    int64     `json:"task_id"`
	Status    string    `json:"status"`    // generating | done | failed
	Content   string    `json:"content"`   // 完整 Markdown，仅 done 有效
	Generator string    `json:"generator"` // 执行摘要来源：llm | template
	Error     string    `json:"error"`     // failed 时的原因
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// UpsertTaskReport 写入/覆盖任务报告行。status 取 generating|done|failed。
func (d *DB) UpsertTaskReport(taskID int64, status, content, generator, errMsg string) error {
	const q = `INSERT INTO task_reports (task_id, status, content, generator, error, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT(task_id) DO UPDATE SET
    status = excluded.status,
    content = excluded.content,
    generator = excluded.generator,
    error = excluded.error,
    updated_at = CURRENT_TIMESTAMP`
	_, err := d.Exec(q, taskID, status, content, generator, errMsg)
	return err
}

// GetTaskReport 返回任务报告行；无记录时返回 (nil, nil)。
func (d *DB) GetTaskReport(taskID int64) (*TaskReport, error) {
	const q = `SELECT task_id, status, content, generator, error, created_at, updated_at
FROM task_reports WHERE task_id = ?1`
	var rep TaskReport
	var createdAt, updatedAt sql.NullTime
	err := d.QueryRow(q, taskID).Scan(
		&rep.TaskID, &rep.Status, &rep.Content, &rep.Generator, &rep.Error,
		&createdAt, &updatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if createdAt.Valid {
		rep.CreatedAt = createdAt.Time
	}
	if updatedAt.Valid {
		rep.UpdatedAt = updatedAt.Time
	}
	return &rep, nil
}
