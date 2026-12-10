package server

import "github.com/Quneice/CTF-PEA/agent"

// assetOpsContextBlock renders (once per task) the code-owned
// <asset-ops-context> tail appended to planner/worker/main-agent prompts.
func (s *Server) assetOpsContextBlock(taskID int64) string {
	if taskID <= 0 || s == nil || s.m == nil || s.m.pg == nil {
		return ""
	}
	if cached, ok := s.assetOpsCache.Load(taskID); ok {
		block, _ := cached.(string)
		return block
	}
	block := agent.BuildAssetOpsContext(s.m.pg.Assets(), taskID)
	s.assetOpsCache.Store(taskID, block)
	return block
}
