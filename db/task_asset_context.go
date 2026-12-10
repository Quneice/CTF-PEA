package db

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// ErrTaskAssetLinkNotFound marks a task/asset pair with no link row.
var ErrTaskAssetLinkNotFound = errors.New("task asset link not found")

// TaskAssetContext is one task↔asset link with the engagement context that the
// normalized model adds to task_asset_links.
type TaskAssetContext struct {
	TaskID          int64  `json:"task_id"`
	AssetID         int64  `json:"asset_id"`
	AssetType       string `json:"asset_type"`
	Domain          string `json:"domain,omitempty"`
	IP              string `json:"ip,omitempty"`
	URL             string `json:"url,omitempty"`
	ServiceName     string `json:"service_name,omitempty"`
	Source          string `json:"source,omitempty"`
	SourceSummary   string `json:"source_summary,omitempty"`
	SourceNodeID    *int64 `json:"source_node_id,omitempty"`
	NetworkPosition string `json:"network_position"`
	AccessPathID    int64  `json:"access_path_id"`
	EngagementState string `json:"engagement_state"`
	FirstSeenAt     string `json:"first_seen_at,omitempty"`
	LastSeenAt      string `json:"last_seen_at,omitempty"`
}

// TaskAssetContextPatch updates only the provided engagement-context fields.
type TaskAssetContextPatch struct {
	NetworkPosition *string
	AccessPathID    *int64
	EngagementState *string
}

// ListTaskAssetContext returns every asset linked to a task, including assets
// inherited through the legacy task_ids sync trigger.
func (s *AssetStore) ListTaskAssetContext(taskID int64) ([]TaskAssetContext, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if taskID <= 0 {
		return nil, fmt.Errorf("task id is required")
	}
	rows, err := s.db.Query(`
SELECT l.task_id, l.asset_id, a.type,
       COALESCE(a.domain,''), COALESCE(a.ip,''), COALESCE(a.url,''), COALESCE(a.service_name,''),
       l.source, l.source_summary, l.source_node_id,
       l.network_position, l.access_path_id, l.engagement_state,
       COALESCE(CAST(l.first_seen_at AS TEXT),''),
       COALESCE(CAST(l.last_seen_at AS TEXT),'')
FROM task_asset_links l
JOIN assets a ON a.id = l.asset_id
WHERE l.task_id = ?1
ORDER BY l.asset_id`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TaskAssetContext{}
	for rows.Next() {
		var c TaskAssetContext
		var nodeID sql.NullInt64
		if err := rows.Scan(&c.TaskID, &c.AssetID, &c.AssetType, &c.Domain, &c.IP,
			&c.URL, &c.ServiceName, &c.Source, &c.SourceSummary, &nodeID,
			&c.NetworkPosition, &c.AccessPathID, &c.EngagementState,
			&c.FirstSeenAt, &c.LastSeenAt); err != nil {
			return nil, err
		}
		c.SourceNodeID = nullInt64Ptr(nodeID)
		out = append(out, c)
	}
	return out, rows.Err()
}

// UpdateTaskAssetContext patches one link's engagement context.
func (s *AssetStore) UpdateTaskAssetContext(taskID, assetID int64, patch TaskAssetContextPatch) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("asset store unavailable")
	}
	if taskID <= 0 || assetID <= 0 {
		return fmt.Errorf("task id and asset id are required")
	}
	sets := []string{}
	args := []any{}
	if patch.NetworkPosition != nil {
		sets = append(sets, "network_position = ?")
		args = append(args, strings.TrimSpace(*patch.NetworkPosition))
	}
	if patch.AccessPathID != nil {
		sets = append(sets, "access_path_id = ?")
		args = append(args, *patch.AccessPathID)
	}
	if patch.EngagementState != nil {
		sets = append(sets, "engagement_state = ?")
		args = append(args, strings.TrimSpace(*patch.EngagementState))
	}
	if len(sets) == 0 {
		return fmt.Errorf("no asset-context fields to update")
	}
	args = append(args, taskID, assetID)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	res, err := tx.Exec(`UPDATE task_asset_links SET `+strings.Join(sets, ", ")+` WHERE task_id = ? AND asset_id = ?`, args...)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("%w: task %d asset %d", ErrTaskAssetLinkNotFound, taskID, assetID)
	}
	// Keep the asset-level projection in sync with the task-context patch; the
	// DSL/tree/AI summaries read assets.network_position, not the link column.
	if patch.NetworkPosition != nil {
		if _, err := tx.Exec(`UPDATE assets SET network_position=?1 WHERE id=?2`,
			strings.TrimSpace(*patch.NetworkPosition), assetID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
