package db

import (
	"database/sql"
	"fmt"
	"strings"
)

// defaultAssetCategories are the built-in business categories. company_id is
// NULL for these templates; companies may add their own on top.
var defaultAssetCategories = []struct {
	Code string
	Name string
}{
	{"oa", "OA"},
	{"erp", "ERP"},
	{"crm", "CRM"},
	{"hr", "HR"},
	{"portal", "门户"},
	{"mail", "邮件"},
	{"vpn", "VPN"},
	{"network_device", "网络设备"},
	{"security_device", "安全设备"},
	{"database", "数据库"},
	{"middleware", "中间件"},
	{"cloud", "云平台"},
	{"other", "其他"},
}

// EnsureDefaultAssetCategories seeds the built-in category tree for a company
// (0 means the global template set). It is idempotent.
func (s *AssetStore) EnsureDefaultAssetCategories(companyID int64) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := ensureDefaultAssetCategoriesTx(tx, companyID); err != nil {
		return err
	}
	return tx.Commit()
}

func ensureDefaultAssetCategoriesTx(tx *sql.Tx, companyID int64) error {
	for _, c := range defaultAssetCategories {
		if _, err := ensureAssetCategoryTx(tx, companyID, c.Code, c.Name, "business_system"); err != nil {
			return err
		}
	}
	return nil
}

// AssetCategoryInput is one category definition. CompanyID 0 means the global
// template set.
type AssetCategoryInput struct {
	CompanyID    int64
	ParentID     int64
	Code         string
	Name         string
	CategoryType string
	Description  string
	SortOrder    int
}

// ListAssetCategories returns global templates plus (when companyID > 0) that
// company's own categories.
func (s *AssetStore) ListAssetCategories(companyID int64) ([]AssetCategory, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	rows, err := s.db.Query(`
SELECT id, company_id, parent_id, code, name, category_type, description,
       sort_order, enabled, created_at, updated_at
FROM asset_categories
WHERE company_id IS NULL OR company_id = ?1
ORDER BY sort_order, id`, companyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetCategory{}
	for rows.Next() {
		var c AssetCategory
		var company, parent sql.NullInt64
		var enabled int
		if err := rows.Scan(&c.ID, &company, &parent, &c.Code, &c.Name, &c.CategoryType,
			&c.Description, &c.SortOrder, &enabled, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		c.CompanyID = nullInt64Ptr(company)
		c.ParentID = nullInt64Ptr(parent)
		c.Enabled = enabled != 0
		out = append(out, c)
	}
	return out, rows.Err()
}

// CreateAssetCategory creates or updates one category by (company, code).
func (s *AssetStore) CreateAssetCategory(in AssetCategoryInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if strings.TrimSpace(in.Code) == "" || strings.TrimSpace(in.Name) == "" {
		return 0, fmt.Errorf("category code and name are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, err := ensureAssetCategoryTx(tx, in.CompanyID, in.Code, in.Name, in.CategoryType)
	if err != nil {
		return 0, err
	}
	var parent any
	if in.ParentID > 0 {
		parent = in.ParentID
	}
	if _, err := tx.Exec(`
UPDATE asset_categories
SET parent_id = ?1, name = ?2, description = ?3, sort_order = ?4, updated_at = CURRENT_TIMESTAMP
WHERE id = ?5`, parent, in.Name, in.Description, in.SortOrder, id); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

// AssetCategorySuggestion is one AI-proposed classification awaiting review.
type AssetCategorySuggestion struct {
	ID         int64   `json:"id"`
	AssetID    int64   `json:"asset_id"`
	CategoryID int64   `json:"category_id"`
	Confidence float64 `json:"confidence"`
	Reason     string  `json:"reason,omitempty"`
	Source     string  `json:"source,omitempty"`
	Status     string  `json:"status"`
}

// AddAssetCategorySuggestion records a pending suggestion without touching
// asset_category_links, so human categories are never overwritten.
func (s *AssetStore) AddAssetCategorySuggestion(in AssetCategorySuggestion) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.AssetID <= 0 || in.CategoryID <= 0 {
		return 0, fmt.Errorf("asset id and category id are required")
	}
	status := defaultString(in.Status, "pending")
	source := defaultString(in.Source, "ai")
	res, err := s.db.Exec(`
INSERT OR IGNORE INTO asset_category_suggestions(asset_id, category_id, confidence, reason, source, status)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)`, in.AssetID, in.CategoryID, in.Confidence, in.Reason, source, status)
	if err != nil {
		return 0, err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return res.LastInsertId()
	}
	var id int64
	if err := s.db.QueryRow(`
SELECT id FROM asset_category_suggestions
WHERE asset_id=?1 AND category_id=?2 AND status=?3
ORDER BY id DESC LIMIT 1`, in.AssetID, in.CategoryID, status).Scan(&id); err != nil {
		return 0, err
	}
	return id, nil
}

// ListAssetCategorySuggestions returns suggestions for one asset, newest first.
func (s *AssetStore) ListAssetCategorySuggestions(assetID int64, status string) ([]AssetCategorySuggestion, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	q := `SELECT id, asset_id, category_id, confidence, reason, source, status
FROM asset_category_suggestions WHERE asset_id=?1`
	args := []any{assetID}
	if status != "" {
		q += " AND status=?2"
		args = append(args, status)
	}
	q += " ORDER BY id DESC"
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetCategorySuggestion{}
	for rows.Next() {
		var x AssetCategorySuggestion
		if err := rows.Scan(&x.ID, &x.AssetID, &x.CategoryID, &x.Confidence, &x.Reason, &x.Source, &x.Status); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// UnclassifiedAssets lists assets with no category link, oldest first.
func (s *AssetStore) UnclassifiedAssets(limit int) ([]*Asset, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.db.Query(assetSelectCols+`
WHERE NOT EXISTS (SELECT 1 FROM asset_category_links l WHERE l.asset_id = assets.id)
ORDER BY id
LIMIT ?1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

// SetAssetCategories replaces an asset's category links and mirrors the first
// category into assets.primary_category_id for cheap list filtering.
func (s *AssetStore) SetAssetCategories(assetID int64, categoryIDs []int64) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return fmt.Errorf("asset id is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if _, err := tx.Exec(`DELETE FROM asset_category_links WHERE asset_id=?1`, assetID); err != nil {
		return err
	}
	primary := int64(0)
	for _, categoryID := range categoryIDs {
		if categoryID <= 0 {
			continue
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO asset_category_links(asset_id, category_id) VALUES (?1, ?2)`, assetID, categoryID); err != nil {
			return err
		}
		if primary == 0 {
			primary = categoryID
		}
	}
	if _, err := tx.Exec(`UPDATE assets SET primary_category_id=?1 WHERE id=?2`, primary, assetID); err != nil {
		return err
	}
	return tx.Commit()
}

func ensureAssetCategoryTx(tx *sql.Tx, companyID int64, code, name, categoryType string) (int64, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return 0, fmt.Errorf("category code is required")
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_categories
WHERE COALESCE(company_id,0)=?1 AND code=?2
LIMIT 1`, companyID, code).Scan(&id)
	if err == nil {
		return id, nil
	}
	if err != sql.ErrNoRows {
		return 0, err
	}
	var company any
	if companyID > 0 {
		company = companyID
	}
	if categoryType == "" {
		categoryType = "business_system"
	}
	if err := tx.QueryRow(`
INSERT INTO asset_categories(company_id, code, name, category_type)
VALUES (?1, ?2, ?3, ?4)
RETURNING id`, company, code, name, categoryType).Scan(&id); err != nil {
		return 0, fmt.Errorf("insert asset category %q: %w", code, err)
	}
	return id, nil
}

func linkAssetCategoryTx(tx *sql.Tx, assetID, categoryID int64) (bool, error) {
	res, err := tx.Exec(`INSERT OR IGNORE INTO asset_category_links(asset_id, category_id) VALUES (?1, ?2)`, assetID, categoryID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func ensureAssetTagTx(tx *sql.Tx, companyID int64, name, category string) (int64, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, fmt.Errorf("tag name is required")
	}
	if category == "" {
		category = "custom"
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_tags
WHERE COALESCE(company_id,0)=?1 AND category=?2 AND name=?3
LIMIT 1`, companyID, category, name).Scan(&id)
	if err == nil {
		return id, nil
	}
	if err != sql.ErrNoRows {
		return 0, err
	}
	var company any
	if companyID > 0 {
		company = companyID
	}
	if err := tx.QueryRow(`
INSERT INTO asset_tags(company_id, name, category)
VALUES (?1, ?2, ?3)
RETURNING id`, company, name, category).Scan(&id); err != nil {
		return 0, fmt.Errorf("insert asset tag %q: %w", name, err)
	}
	return id, nil
}

func linkAssetTagTx(tx *sql.Tx, assetID, tagID int64) (bool, error) {
	res, err := tx.Exec(`INSERT OR IGNORE INTO asset_tag_links(asset_id, tag_id) VALUES (?1, ?2)`, assetID, tagID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// legacyCategoryCode turns a legacy free-text app category into a stable code.
func legacyCategoryCode(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		return ""
	}
	name = strings.ReplaceAll(name, " ", "_")
	return "legacy_" + name
}
