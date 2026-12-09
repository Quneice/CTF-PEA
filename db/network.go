package db

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"strings"
)

// =====================================================================
// 内网资产模型:网络分段 / 跳板 / 主机访问 / 可达路径
// 见 docs/superpowers/specs/2026-12-09-phase-agents-and-internal-network-design.md §5
// =====================================================================

// NetworkStore operates on the network_segments / pivots / host_access /
// network_paths tables. It shares the DB handle with the AssetStore it was
// derived from, so network writes and asset writes see the same transaction
// when the caller is inside AssetStore.RunInTx.
type NetworkStore struct {
	db *DB
}

// Network returns a network-model store bound to the same DB.
func (s *AssetStore) Network() *NetworkStore { return &NetworkStore{db: s.db} }

// assetNetworkColumnDDL is added to databases created before the network model
// existed. Both new and old databases go through this path so the columns and
// their foreign keys stay identical regardless of how the DB was created.
var assetNetworkColumnDDL = []struct{ name, ddl string }{
	{"segment_id", "INTEGER REFERENCES network_segments(id) ON DELETE SET NULL"},
	{"via_pivot_id", "INTEGER REFERENCES pivots(id) ON DELETE SET NULL"},
}

// ensureAssetNetworkColumns adds assets.segment_id / assets.via_pivot_id and
// their indexes. SQLite has no ADD COLUMN IF NOT EXISTS, so each column is
// checked with pragma_table_info first. The referenced tables are created by
// schema.sql before this runs.
func ensureAssetNetworkColumns(ctx context.Context, e schemaQueryExecer) error {
	for _, col := range assetNetworkColumnDDL {
		var n int
		if err := e.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('assets') WHERE name=?1`, col.name).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := e.ExecContext(ctx, "ALTER TABLE assets ADD COLUMN "+col.name+" "+col.ddl); err != nil {
				return fmt.Errorf("add assets.%s: %w", col.name, err)
			}
		}
	}
	for _, idx := range []string{
		`CREATE INDEX IF NOT EXISTS idx_assets_segment ON assets(segment_id) WHERE segment_id IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_assets_via_pivot ON assets(via_pivot_id) WHERE via_pivot_id IS NOT NULL`,
	} {
		if _, err := e.ExecContext(ctx, idx); err != nil {
			return fmt.Errorf("create asset network index: %w", err)
		}
	}
	return nil
}

// NetworkSegment is one row of network_segments: a named CIDR that carries a
// fixed three-layer zone plus an optional parent for nested security domains.
type NetworkSegment struct {
	ID           int64  `json:"id"`
	CompanyID    *int64 `json:"company_id,omitempty"`
	CIDR         string `json:"cidr"`
	Label        string `json:"label"`
	Layer        string `json:"layer"`
	ParentID     *int64 `json:"parent_id,omitempty"`
	SourceTaskID *int64 `json:"source_task_id,omitempty"`
	Source       string `json:"source,omitempty"`
	Confidence   string `json:"confidence"`
	Evidence     string `json:"evidence,omitempty"`
	CreatedAt    string `json:"created_at,omitempty"`
	UpdatedAt    string `json:"updated_at,omitempty"`
}

// SegmentReq is the write shape for UpsertSegment. Empty Layer defaults to
// internal; empty Confidence defaults to inferred.
type SegmentReq struct {
	CompanyID    *int64
	CIDR         string
	Label        string
	Layer        string
	ParentID     *int64
	SourceTaskID int64
	Source       string
	Confidence   string
	Evidence     string
}

const networkSegmentCols = `id, company_id, cidr, label, layer, parent_id, source_task_id,
       source, confidence, evidence, CAST(created_at AS TEXT), CAST(updated_at AS TEXT)`

func scanNetworkSegment(sc interface{ Scan(...any) error }) (*NetworkSegment, error) {
	var seg NetworkSegment
	var companyID, parentID, sourceTaskID sql.NullInt64
	if err := sc.Scan(&seg.ID, &companyID, &seg.CIDR, &seg.Label, &seg.Layer, &parentID, &sourceTaskID,
		&seg.Source, &seg.Confidence, &seg.Evidence, &seg.CreatedAt, &seg.UpdatedAt); err != nil {
		return nil, err
	}
	if companyID.Valid {
		v := companyID.Int64
		seg.CompanyID = &v
	}
	if parentID.Valid {
		v := parentID.Int64
		seg.ParentID = &v
	}
	if sourceTaskID.Valid {
		v := sourceTaskID.Int64
		seg.SourceTaskID = &v
	}
	return &seg, nil
}

// UpsertSegment validates and idempotently writes one CIDR segment. Identity is
// (company_id, cidr) with a NULL company treated as 0.
func (n *NetworkStore) UpsertSegment(req SegmentReq) (int64, error) {
	_, network, err := net.ParseCIDR(strings.TrimSpace(req.CIDR))
	if err != nil {
		return 0, fmt.Errorf("非法 CIDR %q: %w", req.CIDR, err)
	}
	cidr := network.String()
	layer := strings.TrimSpace(req.Layer)
	if layer == "" {
		layer = "internal"
	}
	switch layer {
	case "internet", "boundary", "internal":
	default:
		return 0, fmt.Errorf("非法 layer %q（只接受 internet/boundary/internal）", req.Layer)
	}
	confidence := strings.TrimSpace(req.Confidence)
	if confidence == "" {
		confidence = "inferred"
	}
	switch confidence {
	case "observed", "inferred":
	default:
		return 0, fmt.Errorf("非法 confidence %q（只接受 observed/inferred）", req.Confidence)
	}
	var companyID, parentID, sourceTaskID any
	if req.CompanyID != nil {
		companyID = *req.CompanyID
	}
	if req.ParentID != nil {
		parentID = *req.ParentID
	}
	if req.SourceTaskID > 0 {
		sourceTaskID = req.SourceTaskID
	}
	var id int64
	err = n.db.QueryRow(`
INSERT INTO network_segments(company_id, cidr, label, layer, parent_id, source_task_id, source, confidence, evidence)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT (COALESCE(company_id,0), cidr) DO UPDATE SET
    label          = EXCLUDED.label,
    layer          = EXCLUDED.layer,
    parent_id      = COALESCE(EXCLUDED.parent_id, network_segments.parent_id),
    source_task_id = COALESCE(EXCLUDED.source_task_id, network_segments.source_task_id),
    source         = COALESCE(NULLIF(EXCLUDED.source,''), network_segments.source),
    confidence     = EXCLUDED.confidence,
    evidence       = COALESCE(NULLIF(EXCLUDED.evidence,''), network_segments.evidence)
RETURNING id`, companyID, cidr, strings.TrimSpace(req.Label), layer, parentID, sourceTaskID,
		strings.TrimSpace(req.Source), confidence, strings.TrimSpace(req.Evidence)).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("upsert segment: %w", err)
	}
	return id, nil
}

// GetSegment returns one segment, or (nil, nil) when it does not exist.
func (n *NetworkStore) GetSegment(id int64) (*NetworkSegment, error) {
	row := n.db.QueryRow(`SELECT `+networkSegmentCols+` FROM network_segments WHERE id=?1`, id)
	seg, err := scanNetworkSegment(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return seg, err
}

// ListSegments returns segments filtered by company and/or task. taskID>0 keeps
// segments sourced by the task or belonging to the task's company; taskID=0
// applies no task filter.
func (n *NetworkStore) ListSegments(companyID *int64, taskID int64) ([]NetworkSegment, error) {
	q := `SELECT ` + networkSegmentCols + ` FROM network_segments`
	var args []any
	var conds []string
	if companyID != nil {
		args = append(args, *companyID)
		conds = append(conds, fmt.Sprintf("company_id = ?%d", len(args)))
	}
	if taskID > 0 {
		// A task's company_id scopes the segments it can inherit; source_task_id
		// covers engagement-local discoveries with no company.
		args = append(args, taskID)
		p1 := len(args)
		args = append(args, taskID)
		p2 := len(args)
		conds = append(conds, fmt.Sprintf("(source_task_id = ?%d OR company_id = (SELECT company_id FROM tasks WHERE id = ?%d))", p1, p2))
	}
	if len(conds) > 0 {
		q += ` WHERE ` + strings.Join(conds, ` AND `)
	}
	q += ` ORDER BY id`
	rows, err := n.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []NetworkSegment{}
	for rows.Next() {
		seg, err := scanNetworkSegment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *seg)
	}
	return out, rows.Err()
}
