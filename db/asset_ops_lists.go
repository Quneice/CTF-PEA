package db

import (
	"fmt"
	"strings"
)

// AssetOpsFilter selects rows from one ops table. Only fields relevant to the
// requested kind are applied.
type AssetOpsFilter struct {
	CompanyID    int64
	TaskID       int64
	AssetID      int64
	AccessPathID int64
	Status       string
	IntelType    string
	Query        string
	Limit        int
	Offset       int
}

// AssetCategoryCount is one category name with its task-asset count.
type AssetCategoryCount struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// TaskCategoryCounts counts a task's assets per category (uncategorized included).
func (s *AssetStore) TaskCategoryCounts(taskID int64) ([]AssetCategoryCount, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if taskID <= 0 {
		return nil, fmt.Errorf("task id is required")
	}
	rows, err := s.db.Query(`
SELECT COALESCE(c.name,'未分类') AS name, count(DISTINCT a.id) AS n
FROM assets a
LEFT JOIN asset_category_links l ON l.asset_id = a.id
LEFT JOIN asset_categories c ON c.id = l.category_id
WHERE EXISTS (SELECT 1 FROM json_each(a.task_ids) je WHERE je.value = ?1)
GROUP BY COALESCE(c.name,'未分类')
ORDER BY n DESC, name`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetCategoryCount{}
	for rows.Next() {
		var c AssetCategoryCount
		if err := rows.Scan(&c.Name, &c.Count); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// ListAssetOpsRows returns ops-table rows as column maps. It backs the
// read-only agent tools, whose outputs are JSON consumed by an LLM rather than
// compiled DTOs. The kind→table mapping is fixed; caller strings never reach
// SQL text unchanged.
func (s *AssetStore) ListAssetOpsRows(kind string, f AssetOpsFilter) ([]map[string]any, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	var table string
	where := []string{}
	args := []any{}
	switch kind {
	case "access_paths":
		table = "asset_access_paths"
		if f.TaskID > 0 {
			where = append(where, "task_id = ?")
			args = append(args, f.TaskID)
		}
		if f.AssetID > 0 {
			where = append(where, "(entry_asset_id = ? OR target_asset_id = ?)")
			args = append(args, f.AssetID, f.AssetID)
		}
		if f.Status != "" {
			where = append(where, "status = ?")
			args = append(args, f.Status)
		}
	case "access_path_events":
		table = "asset_access_path_events"
		if f.AccessPathID > 0 {
			where = append(where, "access_path_id = ?")
			args = append(args, f.AccessPathID)
		}
		if f.TaskID > 0 {
			where = append(where, "task_id = ?")
			args = append(args, f.TaskID)
		}
	case "credentials":
		table = "asset_credentials"
		where = append(where, "deleted_at IS NULL")
		if f.CompanyID > 0 {
			where = append(where, "company_id = ?")
			args = append(args, f.CompanyID)
		}
		if f.AssetID > 0 {
			where = append(where, "target_asset_id = ?")
			args = append(args, f.AssetID)
		}
		if f.Status != "" {
			where = append(where, "status = ?")
			args = append(args, f.Status)
		}
	case "privileges":
		table = "asset_privileges"
		if f.TaskID > 0 {
			where = append(where, "task_id = ?")
			args = append(args, f.TaskID)
		}
		if f.AssetID > 0 {
			where = append(where, "asset_id = ?")
			args = append(args, f.AssetID)
		}
		if f.Status != "" {
			where = append(where, "status = ?")
			args = append(args, f.Status)
		}
	case "footholds":
		table = "asset_footholds"
		if f.TaskID > 0 {
			where = append(where, "task_id = ?")
			args = append(args, f.TaskID)
		}
		if f.AssetID > 0 {
			where = append(where, "asset_id = ?")
			args = append(args, f.AssetID)
		}
		if f.Status != "" {
			where = append(where, "status = ?")
			args = append(args, f.Status)
		}
	case "attack_steps":
		table = "asset_attack_steps"
		if f.TaskID > 0 {
			where = append(where, "task_id = ?")
			args = append(args, f.TaskID)
		}
		if f.AssetID > 0 {
			where = append(where, "(source_asset_id = ? OR target_asset_id = ?)")
			args = append(args, f.AssetID, f.AssetID)
		}
	case "intel_items":
		table = "asset_intel_items"
		where, args = intelItemsWhere(f, true, args)
	default:
		return nil, fmt.Errorf("unsupported asset ops kind %q", kind)
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	} else if limit > 200 {
		limit = 200
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	q := "SELECT * FROM " + table
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " ORDER BY id DESC LIMIT ? OFFSET ?"
	args = append(args, limit, offset)

	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for rows.Next() {
		raw := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range raw {
			ptrs[i] = &raw[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := make(map[string]any, len(cols))
		for i, col := range cols {
			row[col] = normalizeDBValue(raw[i])
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// intelItemsWhere builds the shared filter for intelligence lists/counts.
// includeType=false is used by the type-count aggregation (counts across types).
func intelItemsWhere(f AssetOpsFilter, includeType bool, args []any) ([]string, []any) {
	where := []string{}
	if f.CompanyID > 0 {
		where = append(where, "company_id = ?")
		args = append(args, f.CompanyID)
	}
	if f.TaskID > 0 {
		where = append(where, "task_id = ?")
		args = append(args, f.TaskID)
	}
	if f.AssetID > 0 {
		where = append(where, "related_asset_id = ?")
		args = append(args, f.AssetID)
	}
	if f.Status != "" {
		where = append(where, "status = ?")
		args = append(args, f.Status)
	}
	if includeType && strings.TrimSpace(f.IntelType) != "" {
		where = append(where, "intel_type = ?")
		args = append(args, strings.TrimSpace(f.IntelType))
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + q + "%"
		where = append(where, "(title LIKE ? OR value LIKE ? OR source_url LIKE ? OR source LIKE ? OR attributes LIKE ?)")
		args = append(args, like, like, like, like, like)
	}
	return where, args
}

// IntelTypeCounts returns per-type counts under the same filters as the list
// (excluding the type filter itself, so the UI can render all category chips).
func (s *AssetStore) IntelTypeCounts(f AssetOpsFilter) (map[string]int, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	where, args := intelItemsWhere(f, false, nil)
	q := "SELECT intel_type, count(*) FROM asset_intel_items"
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " GROUP BY intel_type"
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var typ string
		var n int
		if err := rows.Scan(&typ, &n); err != nil {
			return nil, err
		}
		out[typ] = n
	}
	return out, rows.Err()
}
