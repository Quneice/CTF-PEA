package server

import (
	"context"
	"strconv"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

// chatTaskTools builds a per-task ToolSet for a chat run whose ctx carries a
// task id (conversation.task_id). ToolResolve then keeps only the tools bound to
// that chat agent, but every kept tool now has the task's ExplorationStore —
// record_fact / report_finding / graph reads work instead of refusing with
// "需要任务上下文".
//
// Falls back to a store opened from the DB when the task is not resident in the
// manager (finished/archived task still linked to a conversation).
func (s *Server) chatTaskTools(ctx context.Context, agentKey string) ([]actool.CoreTool, func()) {
	if s == nil || s.m == nil {
		return nil, nil
	}
	ri := agent.RunInfoFrom(ctx)
	if ri.TaskID <= 0 {
		return nil, nil
	}
	id := strconv.FormatInt(ri.TaskID, 10)
	var store *db.ExplorationStore
	coverageEnabled := true
	if t, ok := s.m.Task(id); ok && t != nil {
		store = t.Store
		coverageEnabled = t.CoverageEnabled
	} else if row, err := s.m.pg.GetTask(ri.TaskID); err == nil && row != nil {
		if row.ExplorationID > 0 {
			store = s.m.pg.Exploration(row.ExplorationID)
		}
		coverageEnabled = row.CoverageEnabled
	}
	if store == nil {
		return nil, nil
	}
	ts := agent.NewToolSet(store, agentKey)
	ts.SetTaskID(ri.TaskID)
	ts.SetCoverageEnabled(coverageEnabled)
	if as := s.m.Assets(); as != nil {
		ts.SetAssetStore(as, as.Companies())
	}
	return ts.DropCoverageTools(ts.AllDomainTools()), nil
}
