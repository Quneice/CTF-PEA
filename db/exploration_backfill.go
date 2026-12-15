package db

import "fmt"

// orphanExplorationEdgesBackfillKey gates the one-shot repair of exploration
// graphs written before chat/task-context facts and findings were linked.
const orphanExplorationEdgesBackfillKey = "exploration.orphan_edges_backfill_v1"

// BackfillOrphanExplorationEdges attaches fully isolated exploration nodes to
// their task's origin fact. Facts/findings written from a chat conversation have
// no intent, so older records had no edges at all and the graph tab rendered
// floating cards. The repair is idempotent and guarded by a settings flag.
func (d *DB) BackfillOrphanExplorationEdges() (int64, error) {
	if v, ok, err := d.GetSetting(orphanExplorationEdgesBackfillKey); err != nil {
		return 0, err
	} else if ok && v != "" {
		return 0, nil
	}
	res, err := d.Exec(`
INSERT INTO exploration_edges(exploration_id, src_id, rel, dst_id)
SELECT o.exploration_id, o.id,
       CASE WHEN n.kind='goal' THEN 'spawns' ELSE 'derived_from' END,
       n.id
FROM exploration_nodes o
JOIN exploration_nodes n ON n.exploration_id=o.exploration_id
WHERE o.kind='fact' AND o.state='origin'
  AND n.kind IN ('intent','fact','finding','goal')
  AND n.id <> o.id
  AND NOT EXISTS (
    SELECT 1 FROM exploration_edges e
    WHERE e.exploration_id=n.exploration_id AND (e.src_id=n.id OR e.dst_id=n.id)
  )
ON CONFLICT (exploration_id, src_id, rel, dst_id) DO NOTHING`)
	if err != nil {
		return 0, fmt.Errorf("backfill orphan exploration edges: %w", err)
	}
	n, _ := res.RowsAffected()
	if err := d.SetSetting(orphanExplorationEdgesBackfillKey, "1"); err != nil {
		return n, err
	}
	return n, nil
}
