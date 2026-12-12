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

func validateNetworkEnum(field, value string, allowed ...string) error {
	for _, a := range allowed {
		if value == a {
			return nil
		}
	}
	return fmt.Errorf("非法 %s %q（只接受 %s）", field, value, strings.Join(allowed, "/"))
}

func validatePort(field string, port *int) error {
	if port == nil {
		return nil
	}
	if *port < 1 || *port > 65535 {
		return fmt.Errorf("非法 %s %d（1-65535）", field, *port)
	}
	return nil
}

// Pivot is one row of pivots: an established tunnel/reverse proxy/port forward
// that later phases can discover and reuse.
type Pivot struct {
	ID              int64  `json:"id"`
	TaskID          int64  `json:"task_id"`
	EntryAssetID    *int64 `json:"entry_asset_id,omitempty"`
	Kind            string `json:"kind"`
	ListenHost      string `json:"listen_host,omitempty"`
	ListenPort      *int   `json:"listen_port,omitempty"`
	ProxyURL        string `json:"proxy_url,omitempty"`
	RemoteHost      string `json:"remote_host,omitempty"`
	RemotePort      *int   `json:"remote_port,omitempty"`
	TargetCIDR      string `json:"target_cidr,omitempty"`
	TargetSegmentID *int64 `json:"target_segment_id,omitempty"`
	Status          string `json:"status"`
	OwnerIntentID   *int64 `json:"owner_intent_id,omitempty"`
	OwnerPhase      string `json:"owner_phase,omitempty"`
	Evidence        string `json:"evidence,omitempty"`
	CreatedAt       string `json:"created_at,omitempty"`
	LastCheckAt     string `json:"last_check_at,omitempty"`
}

// PivotReq is the write shape for CreatePivot. Empty Status defaults to active.
type PivotReq struct {
	TaskID          int64
	EntryAssetID    *int64
	Kind            string
	ListenHost      string
	ListenPort      *int
	ProxyURL        string
	RemoteHost      string
	RemotePort      *int
	TargetCIDR      string
	TargetSegmentID *int64
	OwnerIntentID   *int64
	OwnerPhase      string
	Evidence        string
}

const pivotCols = `id, task_id, entry_asset_id, kind, listen_host, listen_port, proxy_url,
       remote_host, remote_port, target_cidr, target_segment_id, status,
       owner_intent_id, owner_phase, evidence, CAST(created_at AS TEXT), COALESCE(CAST(last_check_at AS TEXT),'')`

func scanPivot(sc interface{ Scan(...any) error }) (*Pivot, error) {
	var p Pivot
	var entryAssetID, listenPort, remotePort, targetSegmentID, ownerIntentID sql.NullInt64
	if err := sc.Scan(&p.ID, &p.TaskID, &entryAssetID, &p.Kind, &p.ListenHost, &listenPort, &p.ProxyURL,
		&p.RemoteHost, &remotePort, &p.TargetCIDR, &targetSegmentID, &p.Status,
		&ownerIntentID, &p.OwnerPhase, &p.Evidence, &p.CreatedAt, &p.LastCheckAt); err != nil {
		return nil, err
	}
	if entryAssetID.Valid {
		v := entryAssetID.Int64
		p.EntryAssetID = &v
	}
	if listenPort.Valid {
		v := int(listenPort.Int64)
		p.ListenPort = &v
	}
	if remotePort.Valid {
		v := int(remotePort.Int64)
		p.RemotePort = &v
	}
	if targetSegmentID.Valid {
		v := targetSegmentID.Int64
		p.TargetSegmentID = &v
	}
	if ownerIntentID.Valid {
		v := ownerIntentID.Int64
		p.OwnerIntentID = &v
	}
	return &p, nil
}

// CreatePivot validates and inserts one pivot. It does not create path edges;
// callers that know the topology call AddPath (the tool layer does both).
func (n *NetworkStore) CreatePivot(req PivotReq) (int64, error) {
	if req.TaskID <= 0 {
		return 0, fmt.Errorf("task_id 必填")
	}
	kind := strings.TrimSpace(req.Kind)
	if err := validateNetworkEnum("pivot kind", kind, "socks5", "http", "port_forward", "reverse_http", "tunnel"); err != nil {
		return 0, err
	}
	if err := validatePort("listen_port", req.ListenPort); err != nil {
		return 0, err
	}
	if err := validatePort("remote_port", req.RemotePort); err != nil {
		return 0, err
	}
	targetCIDR := strings.TrimSpace(req.TargetCIDR)
	if targetCIDR != "" {
		_, network, err := net.ParseCIDR(targetCIDR)
		if err != nil {
			return 0, fmt.Errorf("非法 target_cidr %q: %w", req.TargetCIDR, err)
		}
		targetCIDR = network.String()
	}
	var entryAssetID, listenPort, remotePort, targetSegmentID, ownerIntentID any
	if req.EntryAssetID != nil {
		entryAssetID = *req.EntryAssetID
	}
	if req.ListenPort != nil {
		listenPort = *req.ListenPort
	}
	if req.RemotePort != nil {
		remotePort = *req.RemotePort
	}
	if req.TargetSegmentID != nil {
		targetSegmentID = *req.TargetSegmentID
	}
	if req.OwnerIntentID != nil {
		ownerIntentID = *req.OwnerIntentID
	}
	var id int64
	err := n.db.QueryRow(`
INSERT INTO pivots(task_id, entry_asset_id, kind, listen_host, listen_port, proxy_url, remote_host, remote_port, target_cidr, target_segment_id, status, owner_intent_id, owner_phase, evidence)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
RETURNING id`, req.TaskID, entryAssetID, kind, strings.TrimSpace(req.ListenHost), listenPort,
		strings.TrimSpace(req.ProxyURL), strings.TrimSpace(req.RemoteHost), remotePort,
		targetCIDR, targetSegmentID, "active", ownerIntentID, strings.TrimSpace(req.OwnerPhase),
		strings.TrimSpace(req.Evidence)).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("create pivot: %w", err)
	}
	return id, nil
}

// ListPivots returns a task's pivots, optionally filtered by status.
func (n *NetworkStore) ListPivots(taskID int64, status string) ([]Pivot, error) {
	q := `SELECT ` + pivotCols + ` FROM pivots WHERE task_id=?1`
	args := []any{taskID}
	if status = strings.TrimSpace(status); status != "" {
		args = append(args, status)
		q += fmt.Sprintf(" AND status=?%d", len(args))
	}
	q += ` ORDER BY id`
	rows, err := n.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Pivot{}
	for rows.Next() {
		p, err := scanPivot(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

// ListAllPivots returns pivots across all tasks (asset-library filter options).
func (n *NetworkStore) ListAllPivots(status string) ([]Pivot, error) {
	q := `SELECT ` + pivotCols + ` FROM pivots`
	var args []any
	if status = strings.TrimSpace(status); status != "" {
		args = append(args, status)
		q += ` WHERE status=?1`
	}
	q += ` ORDER BY id`
	rows, err := n.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Pivot{}
	for rows.Next() {
		p, err := scanPivot(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

// ClosePivot marks a task's pivot closed and records the reason in evidence.
func (n *NetworkStore) ClosePivot(taskID, id int64, reason string) error {
	res, err := n.db.Exec(`
UPDATE pivots SET status='closed',
    evidence = CASE WHEN ?3 <> '' THEN ?3 ELSE evidence END,
    last_check_at = CURRENT_TIMESTAMP
WHERE id=?1 AND task_id=?2`, id, taskID, strings.TrimSpace(reason))
	if err != nil {
		return err
	}
	nRow, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if nRow == 0 {
		return fmt.Errorf("pivot %d 不存在于任务 %d", id, taskID)
	}
	return nil
}

// HostAccess is one row of host_access: a live foothold and its privilege level.
type HostAccess struct {
	ID            int64  `json:"id"`
	TaskID        int64  `json:"task_id"`
	AssetID       int64  `json:"asset_id"`
	Kind          string `json:"kind"`
	Privilege     string `json:"privilege,omitempty"`
	Username      string `json:"username,omitempty"`
	CredentialRef string `json:"credential_ref,omitempty"`
	PivotID       *int64 `json:"pivot_id,omitempty"`
	Status        string `json:"status"`
	Evidence      string `json:"evidence,omitempty"`
	OwnerIntentID *int64 `json:"owner_intent_id,omitempty"`
	CreatedAt     string `json:"created_at,omitempty"`
	UpdatedAt     string `json:"updated_at,omitempty"`
}

// HostAccessReq is the write shape for UpsertHostAccess. Empty Status defaults
// to active; empty Privilege is allowed (unknown).
type HostAccessReq struct {
	TaskID        int64
	AssetID       int64
	Kind          string
	Privilege     string
	Username      string
	CredentialRef string
	PivotID       *int64
	Status        string
	Evidence      string
	OwnerIntentID *int64
}

const hostAccessCols = `id, task_id, asset_id, kind, privilege, username, credential_ref,
       pivot_id, status, evidence, owner_intent_id, CAST(created_at AS TEXT), CAST(updated_at AS TEXT)`

func scanHostAccess(sc interface{ Scan(...any) error }) (*HostAccess, error) {
	var h HostAccess
	var pivotID, ownerIntentID sql.NullInt64
	if err := sc.Scan(&h.ID, &h.TaskID, &h.AssetID, &h.Kind, &h.Privilege, &h.Username, &h.CredentialRef,
		&pivotID, &h.Status, &h.Evidence, &ownerIntentID, &h.CreatedAt, &h.UpdatedAt); err != nil {
		return nil, err
	}
	if pivotID.Valid {
		v := pivotID.Int64
		h.PivotID = &v
	}
	if ownerIntentID.Valid {
		v := ownerIntentID.Int64
		h.OwnerIntentID = &v
	}
	return &h, nil
}

// UpsertHostAccess idempotently records a foothold keyed by
// (task, asset, kind, credential_ref).
func (n *NetworkStore) UpsertHostAccess(req HostAccessReq) (int64, error) {
	if req.TaskID <= 0 || req.AssetID <= 0 {
		return 0, fmt.Errorf("task_id 和 asset_id 必填")
	}
	kind := strings.TrimSpace(req.Kind)
	if err := validateNetworkEnum("host_access kind", kind, "shell", "ssh", "rdp", "smb", "token", "web", "other"); err != nil {
		return 0, err
	}
	privilege := strings.TrimSpace(req.Privilege)
	if err := validateNetworkEnum("privilege", privilege, "", "user", "admin", "system", "domain_admin"); err != nil {
		return 0, err
	}
	status := strings.TrimSpace(req.Status)
	if status == "" {
		status = "active"
	}
	if err := validateNetworkEnum("host_access status", status, "active", "lost", "closed"); err != nil {
		return 0, err
	}
	var pivotID, ownerIntentID any
	if req.PivotID != nil {
		pivotID = *req.PivotID
	}
	if req.OwnerIntentID != nil {
		ownerIntentID = *req.OwnerIntentID
	}
	var id int64
	err := n.db.QueryRow(`
INSERT INTO host_access(task_id, asset_id, kind, privilege, username, credential_ref, pivot_id, status, evidence, owner_intent_id)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (task_id, asset_id, kind, COALESCE(credential_ref,'')) DO UPDATE SET
    privilege       = EXCLUDED.privilege,
    username        = EXCLUDED.username,
    pivot_id        = COALESCE(EXCLUDED.pivot_id, host_access.pivot_id),
    status          = EXCLUDED.status,
    evidence        = COALESCE(NULLIF(EXCLUDED.evidence,''), host_access.evidence),
    owner_intent_id = COALESCE(EXCLUDED.owner_intent_id, host_access.owner_intent_id),
    updated_at      = CURRENT_TIMESTAMP
RETURNING id`, req.TaskID, req.AssetID, kind, privilege, strings.TrimSpace(req.Username),
		strings.TrimSpace(req.CredentialRef), pivotID, status, strings.TrimSpace(req.Evidence),
		ownerIntentID).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("upsert host access: %w", err)
	}
	return id, nil
}

// ListHostAccess returns a task's host access rows, optionally filtered by asset
// and/or status.
func (n *NetworkStore) ListHostAccess(taskID int64, assetID int64, status string) ([]HostAccess, error) {
	q := `SELECT ` + hostAccessCols + ` FROM host_access WHERE task_id=?1`
	args := []any{taskID}
	if assetID > 0 {
		args = append(args, assetID)
		q += fmt.Sprintf(" AND asset_id=?%d", len(args))
	}
	if status = strings.TrimSpace(status); status != "" {
		args = append(args, status)
		q += fmt.Sprintf(" AND status=?%d", len(args))
	}
	q += ` ORDER BY id`
	rows, err := n.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []HostAccess{}
	for rows.Next() {
		h, err := scanHostAccess(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *h)
	}
	return out, rows.Err()
}

// SetHostAccessStatus updates one row's status within the task.
func (n *NetworkStore) SetHostAccessStatus(taskID, id int64, status string) error {
	if err := validateNetworkEnum("host_access status", status, "active", "lost", "closed"); err != nil {
		return err
	}
	res, err := n.db.Exec(`UPDATE host_access SET status=?3, updated_at=CURRENT_TIMESTAMP WHERE id=?1 AND task_id=?2`, id, taskID, status)
	if err != nil {
		return err
	}
	nRow, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if nRow == 0 {
		return fmt.Errorf("host_access %d 不存在于任务 %d", id, taskID)
	}
	return nil
}

// NetworkPath is one non-containment edge between an asset, a segment, or a pivot.
type NetworkPath struct {
	ID             int64  `json:"id"`
	TaskID         int64  `json:"task_id"`
	SrcKind        string `json:"src_kind"`
	SrcID          int64  `json:"src_id"`
	DstKind        string `json:"dst_kind"`
	DstID          int64  `json:"dst_id"`
	Rel            string `json:"rel"`
	PivotID        *int64 `json:"pivot_id,omitempty"`
	Confidence     string `json:"confidence"`
	Evidence       string `json:"evidence,omitempty"`
	CreatedByPhase string `json:"created_by_phase,omitempty"`
	CreatedAt      string `json:"created_at,omitempty"`
}

// PathReq is the write shape for AddPath. Empty Confidence defaults to inferred.
type PathReq struct {
	TaskID         int64
	SrcKind        string
	SrcID          int64
	DstKind        string
	DstID          int64
	Rel            string
	PivotID        *int64
	Confidence     string
	Evidence       string
	CreatedByPhase string
}

const networkPathCols = `id, task_id, src_kind, src_id, dst_kind, dst_id, rel, pivot_id,
       confidence, evidence, created_by_phase, CAST(created_at AS TEXT)`

func scanNetworkPath(sc interface{ Scan(...any) error }) (*NetworkPath, error) {
	var p NetworkPath
	var pivotID sql.NullInt64
	if err := sc.Scan(&p.ID, &p.TaskID, &p.SrcKind, &p.SrcID, &p.DstKind, &p.DstID, &p.Rel, &pivotID,
		&p.Confidence, &p.Evidence, &p.CreatedByPhase, &p.CreatedAt); err != nil {
		return nil, err
	}
	if pivotID.Valid {
		v := pivotID.Int64
		p.PivotID = &v
	}
	return &p, nil
}

// AddPath idempotently records a reachability/trust edge.
func (n *NetworkStore) AddPath(req PathReq) (int64, error) {
	if req.TaskID <= 0 {
		return 0, fmt.Errorf("task_id 必填")
	}
	srcKind := strings.TrimSpace(req.SrcKind)
	dstKind := strings.TrimSpace(req.DstKind)
	if err := validateNetworkEnum("src_kind", srcKind, "asset", "segment", "pivot"); err != nil {
		return 0, err
	}
	if err := validateNetworkEnum("dst_kind", dstKind, "asset", "segment", "pivot"); err != nil {
		return 0, err
	}
	rel := strings.TrimSpace(req.Rel)
	if err := validateNetworkEnum("rel", rel, "reaches", "via", "trusts"); err != nil {
		return 0, err
	}
	confidence := strings.TrimSpace(req.Confidence)
	if confidence == "" {
		confidence = "inferred"
	}
	if err := validateNetworkEnum("confidence", confidence, "observed", "inferred"); err != nil {
		return 0, err
	}
	var pivotID any
	if req.PivotID != nil {
		pivotID = *req.PivotID
	}
	var id int64
	err := n.db.QueryRow(`
INSERT INTO network_paths(task_id, src_kind, src_id, dst_kind, dst_id, rel, pivot_id, confidence, evidence, created_by_phase)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (task_id, src_kind, src_id, dst_kind, dst_id, rel, COALESCE(pivot_id,0)) DO UPDATE SET
    confidence       = EXCLUDED.confidence,
    evidence         = COALESCE(NULLIF(EXCLUDED.evidence,''), network_paths.evidence),
    created_by_phase = COALESCE(NULLIF(EXCLUDED.created_by_phase,''), network_paths.created_by_phase)
RETURNING id`, req.TaskID, srcKind, req.SrcID, dstKind, req.DstID, rel, pivotID, confidence,
		strings.TrimSpace(req.Evidence), strings.TrimSpace(req.CreatedByPhase)).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("add network path: %w", err)
	}
	return id, nil
}

// ListPaths returns a task's network paths.
func (n *NetworkStore) ListPaths(taskID int64) ([]NetworkPath, error) {
	rows, err := n.db.Query(`SELECT `+networkPathCols+` FROM network_paths WHERE task_id=?1 ORDER BY id`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []NetworkPath{}
	for rows.Next() {
		p, err := scanNetworkPath(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

// SetAssetNetwork links an asset to a segment and/or a pivot. A nil pointer
// leaves that column unchanged (COALESCE), so callers can update one side only.
func (n *NetworkStore) SetAssetNetwork(assetID int64, segmentID, pivotID *int64) error {
	if assetID <= 0 {
		return fmt.Errorf("asset_id 必填")
	}
	var seg, piv any
	if segmentID != nil {
		seg = *segmentID
	}
	if pivotID != nil {
		piv = *pivotID
	}
	// Normalize the hot projection in the same write:
	//   - segment layer decides external/internal (boundary/DMZ count as external);
	//   - a pivot with no explicit segment proves the target is internal.
	// Without this, AI-registered internal assets kept network_position=unknown
	// and disappeared from the internal-network filter/topology.
	res, err := n.db.Exec(`
UPDATE assets SET
    segment_id = COALESCE(?1, segment_id),
    via_pivot_id = COALESCE(?2, via_pivot_id),
    network_position = CASE
        WHEN ?1 IS NOT NULL THEN COALESCE((
            SELECT CASE
                WHEN lower(trim(layer)) = 'internal' THEN 'internal'
                WHEN lower(trim(layer)) IN ('internet','external','boundary','dmz') THEN 'external'
                ELSE NULL
            END FROM network_segments WHERE id = ?1
        ), network_position)
        WHEN ?2 IS NOT NULL AND COALESCE(NULLIF(network_position,''),'unknown') = 'unknown' THEN 'internal'
        ELSE network_position
    END
WHERE id = ?3`, seg, piv, assetID)
	if err != nil {
		return err
	}
	nRow, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if nRow == 0 {
		return fmt.Errorf("asset %d 不存在", assetID)
	}
	return nil
}

// SetAssetNetworkPosition writes the external/internal/unknown projection
// directly (insert_assets explicit network_position, private-IP inference).
func (n *NetworkStore) SetAssetNetworkPosition(assetID int64, position string) error {
	if assetID <= 0 {
		return fmt.Errorf("asset_id 必填")
	}
	switch position {
	case "internal", "external", "unknown":
	default:
		return fmt.Errorf("network_position 只接受 internal|external|unknown,收到 %q", position)
	}
	res, err := n.db.Exec(`UPDATE assets SET network_position=?1 WHERE id=?2`, position, assetID)
	if err != nil {
		return err
	}
	nRow, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if nRow == 0 {
		return fmt.Errorf("asset %d 不存在", assetID)
	}
	return nil
}

// NormalizeAssetNetworkPositions repairs historical rows whose segment/pivot
// linkage was recorded before network_position was derived: unknown positions
// with an internal segment or a pivot become internal, segment internet/
// boundary/DMZ becomes external. Explicit/manual positions are untouched.
func (d *DB) NormalizeAssetNetworkPositions() (int64, error) {
	res, err := d.Exec(`
UPDATE assets SET network_position = CASE
    WHEN EXISTS (SELECT 1 FROM network_segments s
                 WHERE s.id = assets.segment_id AND lower(trim(s.layer)) = 'internal') THEN 'internal'
    WHEN EXISTS (SELECT 1 FROM network_segments s
                 WHERE s.id = assets.segment_id
                   AND lower(trim(s.layer)) IN ('internet','external','boundary','dmz')) THEN 'external'
    WHEN via_pivot_id IS NOT NULL THEN 'internal'
    ELSE network_position
END
WHERE COALESCE(NULLIF(network_position,''),'unknown') = 'unknown'
  AND (segment_id IS NOT NULL OR via_pivot_id IS NOT NULL)`)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// ActiveAccessExists reports whether the task has an active host_access row,
// optionally restricted to the given assets.
func (n *NetworkStore) ActiveAccessExists(taskID int64, assetIDs []int64) (bool, error) {
	q := `SELECT EXISTS(SELECT 1 FROM host_access WHERE task_id=?1 AND status='active'`
	args := []any{taskID}
	if len(assetIDs) > 0 {
		ph := make([]string, 0, len(assetIDs))
		for _, id := range assetIDs {
			args = append(args, id)
			ph = append(ph, fmt.Sprintf("?%d", len(args)))
		}
		q += ` AND asset_id IN (` + strings.Join(ph, ",") + `)`
	}
	q += `)`
	var ok bool
	if err := n.db.QueryRow(q, args...).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}

// ActivePivotExists reports whether the task has an active pivot.
func (n *NetworkStore) ActivePivotExists(taskID int64) (bool, error) {
	var ok bool
	if err := n.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pivots WHERE task_id=?1 AND status='active')`, taskID).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}
