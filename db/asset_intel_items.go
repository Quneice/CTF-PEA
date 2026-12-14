package db

import (
	"database/sql"
	"fmt"
	"net"
	"strings"

	"github.com/Quneice/CTF-PEA/internal/intel"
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
	if in.TaskID <= 0 && in.CompanyID <= 0 {
		return 0, fmt.Errorf("company id or task id is required")
	}
	return s.recordIntelItem(in)
}

// RecordGlobalIntelItem 写入不属于任何任务/公司的全局情报（如流量扫描命中）。
// 去重键为 (0, intel_type, normalized_value)，与任务内同名值互不影响。
func (s *AssetStore) RecordGlobalIntelItem(in AssetIntelItemInput) (int64, error) {
	in.TaskID = 0
	in.CompanyID = 0
	return s.recordIntelItem(in)
}

func (s *AssetStore) recordIntelItem(in AssetIntelItemInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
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

var intelStatuses = map[string]bool{
	"new": true, "suspected": true, "confirmed": true, "dismissed": true,
	"verified": true, "invalid": true, "stale": true,
}

// UpdateAssetIntelItemStatus 更新人工确认状态；自动扫描不会覆盖已确认/已忽略。
func (s *AssetStore) UpdateAssetIntelItemStatus(id int64, status string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	status = strings.ToLower(strings.TrimSpace(status))
	if !intelStatuses[status] {
		return fmt.Errorf("invalid intel status %q", status)
	}
	res, err := s.db.Exec(`UPDATE asset_intel_items
SET status=?1, updated_at=CURRENT_TIMESTAMP WHERE id=?2`, status, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("intel item %d not found", id)
	}
	return nil
}

// ResolveHost 把流量/工具命中的主机反查回资产与公司，用于自动归属。
// 命中 domain/root_domain 或 URL 前缀即可；查不到返回 0,0（全局情报）。
func (s *AssetStore) ResolveHost(rawHost string) (companyID, assetID int64) {
	if s == nil || s.db == nil {
		return 0, 0
	}
	host := strings.ToLower(strings.TrimSpace(rawHost))
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.TrimSuffix(host, ".")
	if host == "" {
		return 0, 0
	}
	err := s.db.QueryRow(`
SELECT COALESCE(company_id,0), id FROM assets
WHERE company_id IS NOT NULL AND (
  lower(domain)=?1 OR lower(root_domain)=?1 OR
  lower(url)='http://'||?1 OR lower(url)='https://'||?1 OR
  lower(url) LIKE 'http://'||?1||'/%' OR lower(url) LIKE 'https://'||?1||'/%' OR
  lower(url) LIKE 'http://'||?1||':%' OR lower(url) LIKE 'https://'||?1||':%'
)
ORDER BY CASE WHEN lower(domain)=?1 THEN 0 WHEN lower(root_domain)=?1 THEN 1 ELSE 2 END
LIMIT 1`, host).Scan(&companyID, &assetID)
	if err != nil {
		return 0, 0
	}
	return companyID, assetID
}

// CompanyIDForHost 只取公司维度（兼容旧调用）。
func (s *AssetStore) CompanyIDForHost(rawHost string) int64 {
	companyID, _ := s.ResolveHost(rawHost)
	return companyID
}

func (s *AssetStore) HasIntelJob(jobID string) (bool, error) {
	if s == nil || s.db == nil {
		return false, fmt.Errorf("asset store unavailable")
	}
	var n int
	err := s.db.QueryRow(`SELECT count(*) FROM intel_ingested_jobs WHERE job_id=?1`, jobID).Scan(&n)
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func (s *AssetStore) MarkIntelJob(jobID string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if strings.TrimSpace(jobID) == "" {
		return fmt.Errorf("job id is required")
	}
	_, err := s.db.Exec(`INSERT OR IGNORE INTO intel_ingested_jobs(job_id) VALUES(?1)`, jobID)
	return err
}

func recordAssetIntelItemTx(tx *sql.Tx, in AssetIntelItemInput) (int64, bool, error) {
	intelType := intel.NormalizeType(in.IntelType)
	status := defaultString(in.Status, "new")
	confidence := in.Confidence
	if confidence <= 0 {
		confidence = 1
	}
	norm := strings.TrimSpace(in.NormalizedValue)
	if norm == "" {
		norm = intel.NormalizeValue(intelType, in.Value)
	}
	if norm == "" {
		norm = hashString(in.Title + "\x00" + in.Value)
	}
	var id int64
	var err error
	switch {
	case in.TaskID > 0:
		err = tx.QueryRow(`
SELECT id FROM asset_intel_items
WHERE task_id=?1 AND intel_type=?2 AND normalized_value=?3
LIMIT 1`, in.TaskID, intelType, norm).Scan(&id)
	case in.CompanyID > 0:
		err = tx.QueryRow(`
SELECT id FROM asset_intel_items
WHERE company_id=?1 AND task_id IS NULL AND intel_type=?2 AND normalized_value=?3
LIMIT 1`, in.CompanyID, intelType, norm).Scan(&id)
	default:
		err = tx.QueryRow(`
SELECT id FROM asset_intel_items
WHERE company_id IS NULL AND task_id IS NULL AND intel_type=?1 AND normalized_value=?2
LIMIT 1`, intelType, norm).Scan(&id)
	}
	if err == nil {
		// 自动扫描/重复命中不得回退人工确认/忽略；confidence 只升不降。
		if _, err := tx.Exec(`
UPDATE asset_intel_items
SET status=CASE
      WHEN status IN ('confirmed','dismissed','verified','invalid','stale') THEN status
      ELSE ?1 END,
    confidence=CASE WHEN ?2 > confidence THEN ?2 ELSE confidence END,
    sensitivity=?3,
    updated_at=CURRENT_TIMESTAMP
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
