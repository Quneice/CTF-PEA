// recon.go —— 侦察工作台情报存储（recon_records 表）。
// server 层后台同步器把 sidecar 已完成的侦察 job 按 job_id 幂等归一化落库
// （见 server/recon_sync.go），工作台目标视图、任务提示词 recon-context 注入
// 与 get_recon_results 工具都从这里读。
package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
)

// ReconRecord 是 recon_records 表的一行。Params/Summary 为 JSON 列的解码结果，
// 损坏/空 JSON 一律回退为空对象，读取永不失败。
type ReconRecord struct {
	ID           int64          `json:"id"`
	JobID        string         `json:"job_id"`
	ToolID       string         `json:"tool_id"`
	Target       string         `json:"target"`
	RootDomain   string         `json:"root_domain,omitempty"`
	Params       map[string]any `json:"params"`
	Summary      map[string]any `json:"summary"`
	StdoutTail   string         `json:"stdout_tail,omitempty"`
	JobCreatedAt string         `json:"job_created_at"` // sidecar 侧 RFC3339
	IngestedAt   string         `json:"ingested_at,omitempty"`
}

// ReconTarget 是工作台目标列表的聚合行：一个 target 上跑过的工具数与最近时间。
type ReconTarget struct {
	Target     string `json:"target"`
	RootDomain string `json:"root_domain,omitempty"`
	Tools      int    `json:"tools"`
	LastSeen   string `json:"last_seen"`
}

// ReconStore 操作 recon_records 表。
type ReconStore struct{ db *DB }

// Recon 返回侦察情报 store。
func (d *DB) Recon() *ReconStore { return &ReconStore{db: d} }

// Recon 从资产 store 拿同一把句柄（agent 层只有 AssetStore 引用时使用）。
func (s *AssetStore) Recon() *ReconStore { return s.db.Recon() }

func reconJSON(v map[string]any) string {
	if v == nil {
		return "{}"
	}
	b, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(b)
}

func reconUnJSON(s string) map[string]any {
	m := map[string]any{}
	if s != "" {
		_ = json.Unmarshal([]byte(s), &m)
	}
	return m
}

// Upsert 按 job_id 幂等写入/覆盖一条侦察记录。
func (s *ReconStore) Upsert(rec *ReconRecord) error {
	const q = `INSERT INTO recon_records (job_id, tool_id, target, root_domain, params_json, summary_json, stdout_tail, job_created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
ON CONFLICT(job_id) DO UPDATE SET
    tool_id = excluded.tool_id,
    target = excluded.target,
    root_domain = excluded.root_domain,
    params_json = excluded.params_json,
    summary_json = excluded.summary_json,
    stdout_tail = excluded.stdout_tail,
    job_created_at = excluded.job_created_at,
    ingested_at = CURRENT_TIMESTAMP`
	_, err := s.db.Exec(q, rec.JobID, rec.ToolID, rec.Target, rec.RootDomain,
		reconJSON(rec.Params), reconJSON(rec.Summary), rec.StdoutTail, rec.JobCreatedAt)
	return err
}

// HasJobID 报告某 sidecar job 是否已入库（同步器去重用）。
func (s *ReconStore) HasJobID(jobID string) (bool, error) {
	var one int
	err := s.db.QueryRow(`SELECT 1 FROM recon_records WHERE job_id = ?1`, jobID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// List 按 job_created_at 新到旧返回记录；target/tool_id 为空串时不过滤；
// limit<=0 取默认 50，上限 200。
func (s *ReconStore) List(target, toolID string, limit int) ([]ReconRecord, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	where := ""
	args := []any{}
	if target != "" {
		where = " WHERE target = ?1"
		args = append(args, target)
	}
	if toolID != "" {
		if where == "" {
			where = " WHERE tool_id = ?1"
		} else {
			where += " AND tool_id = ?2"
		}
		args = append(args, toolID)
	}
	args = append(args, limit)
	q := `SELECT id, job_id, tool_id, target, root_domain, params_json, summary_json, stdout_tail, job_created_at, ingested_at
FROM recon_records` + where + `
ORDER BY job_created_at DESC, id DESC
LIMIT ?` + strconv.Itoa(len(args))
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ReconRecord
	for rows.Next() {
		var rec ReconRecord
		var paramsJSON, summaryJSON string
		var ingested sql.NullString
		if err := rows.Scan(&rec.ID, &rec.JobID, &rec.ToolID, &rec.Target, &rec.RootDomain,
			&paramsJSON, &summaryJSON, &rec.StdoutTail, &rec.JobCreatedAt, &ingested); err != nil {
			return nil, err
		}
		rec.Params = reconUnJSON(paramsJSON)
		rec.Summary = reconUnJSON(summaryJSON)
		rec.IngestedAt = ingested.String
		out = append(out, rec)
	}
	return out, rows.Err()
}

// DistinctTargets 返回目标视图聚合行，最近使用在前。
func (s *ReconStore) DistinctTargets() ([]ReconTarget, error) {
	rows, err := s.db.Query(`SELECT target, MAX(root_domain), COUNT(DISTINCT tool_id), MAX(job_created_at)
FROM recon_records
GROUP BY target
ORDER BY MAX(job_created_at) DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ReconTarget
	for rows.Next() {
		var t ReconTarget
		if err := rows.Scan(&t.Target, &t.RootDomain, &t.Tools, &t.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// Delete 按 job_id 删除记录并写入墓碑：后台同步器据此跳过同一 sidecar job 的
// 重复入库（否则用户删掉的记录会在下一拍被 job 列表复活）。重复删除幂等。
func (s *ReconStore) Delete(jobID string) error {
	if _, err := s.db.Exec(`INSERT OR IGNORE INTO recon_tombstones (job_id) VALUES (?1)`, jobID); err != nil {
		return err
	}
	_, err := s.db.Exec(`DELETE FROM recon_records WHERE job_id = ?1`, jobID)
	return err
}

// IsDeleted 报告该 job 是否被用户显式删除过（同步器入库前的跳过检查）。
func (s *ReconStore) IsDeleted(jobID string) (bool, error) {
	var one int
	err := s.db.QueryRow(`SELECT 1 FROM recon_tombstones WHERE job_id = ?1`, jobID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}
