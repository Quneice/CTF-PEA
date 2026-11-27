package nday

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// PocRun is one POC execution record.
type PocRun struct {
	ID          int64      `json:"id"`
	PocID       int64      `json:"poc_id"`
	TaskID      int64      `json:"task_id,omitempty"`
	Target      string     `json:"target"`
	Status      string     `json:"status"`
	ExitCode    int        `json:"exit_code"`
	Stdout      string     `json:"stdout,omitempty"`
	Stderr      string     `json:"stderr,omitempty"`
	Evidence    string     `json:"evidence,omitempty"`
	TrafficHint string     `json:"traffic_hint,omitempty"`
	StartedAt   time.Time  `json:"started_at"`
	FinishedAt  *time.Time `json:"finished_at,omitempty"`
}

// PocRunFilter narrows ListPocRuns.
type PocRunFilter struct {
	PocID    int64
	TaskID   int64
	Page     int
	PageSize int
}

// StartPocRun inserts a running record.
func (s *Store) StartPocRun(pocID, taskID int64, target string) (int64, error) {
	var id int64
	if err := s.db.QueryRow(`INSERT INTO poc_runs(poc_id,task_id,target,status)
VALUES(?1,NULLIF(?2,0),?3,'running') RETURNING id`, pocID, taskID, target).Scan(&id); err != nil {
		return 0, fmt.Errorf("nday: start poc run: %w", err)
	}
	return id, nil
}

// FinishPocRun writes the terminal result and bumps the POC counters.
func (s *Store) FinishPocRun(id int64, status string, exitCode int, stdout, stderr, evidence, trafficHint string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE poc_runs SET status=?2,exit_code=?3,stdout=?4,stderr=?5,evidence=?6,
traffic_hint=?7,finished_at=CURRENT_TIMESTAMP WHERE id=?1`, id, status, exitCode, stdout, stderr, evidence, trafficHint)
	if err != nil {
		return fmt.Errorf("nday: finish poc run: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("nday: poc run %d not found", id)
	}
	if _, err := tx.Exec(`UPDATE pocs SET run_count=run_count+1,last_run_at=CURRENT_TIMESTAMP
WHERE id=(SELECT poc_id FROM poc_runs WHERE id=?1)`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// ListPocRuns returns newest runs first.
func (s *Store) ListPocRuns(filter PocRunFilter) ([]*PocRun, error) {
	if filter.Page <= 0 {
		filter.Page = 1
	}
	if filter.PageSize <= 0 {
		filter.PageSize = 20
	}
	if filter.PageSize > 100 {
		filter.PageSize = 100
	}
	var where []string
	var args []any
	if filter.PocID > 0 {
		where = append(where, "poc_id = ?")
		args = append(args, filter.PocID)
	}
	if filter.TaskID > 0 {
		where = append(where, "task_id = ?")
		args = append(args, filter.TaskID)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}
	pageArgs := append(append([]any{}, args...), filter.PageSize, (filter.Page-1)*filter.PageSize)
	rows, err := s.db.Query(`SELECT id,poc_id,COALESCE(task_id,0),target,status,COALESCE(exit_code,0),
COALESCE(stdout,''),COALESCE(stderr,''),COALESCE(evidence,''),COALESCE(traffic_hint,''),started_at,finished_at
FROM poc_runs`+whereSQL+` ORDER BY id DESC LIMIT ? OFFSET ?`, pageArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*PocRun{}
	for rows.Next() {
		r := &PocRun{}
		var finished sql.NullTime
		if err := rows.Scan(&r.ID, &r.PocID, &r.TaskID, &r.Target, &r.Status, &r.ExitCode,
			&r.Stdout, &r.Stderr, &r.Evidence, &r.TrafficHint, &r.StartedAt, &finished); err != nil {
			return nil, err
		}
		if finished.Valid {
			t := finished.Time
			r.FinishedAt = &t
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
