package server

import (
	"context"
	"encoding/json"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/agent"
)

// toolApproveCleanup lets the human-facing main agent approve the next cleanup
// intent of a task. Approval is one-shot: the engine consumes it atomically.
func (s *Server) toolApproveCleanup() actool.CoreTool {
	return wrTool("approve_cleanup",
		"批准本任务的下一次「痕迹清理」意图（一次性）：清理 agent 只能由人/主 agent 显式发起，且必须先用本工具审批。清理只回收本平台/本次测试自己产生的文件、账号、服务与隧道，不碰目标日志/审计/取证数据。",
		objSchema(map[string]any{
			"approved": map[string]any{"type": "boolean", "description": "true=批准下一次清理；false=撤销审批，默认 true"},
			"reason":   strParam("审批原因/备注（可选）"),
		}),
		func(ctx context.Context, in json.RawMessage) (actool.Result, error) {
			if s == nil || s.m == nil || s.m.pg == nil {
				return actool.Errorf("数据库未就绪"), nil
			}
			taskID := agent.RunInfoFrom(ctx).TaskID
			if taskID <= 0 {
				return actool.Errorf("approve_cleanup 需要任务上下文"), nil
			}
			var a struct {
				Approved *bool  `json:"approved"`
				Reason   string `json:"reason"`
			}
			_ = json.Unmarshal(in, &a)
			approved := true
			if a.Approved != nil {
				approved = *a.Approved
			}
			if err := s.m.pg.SetTaskCleanupApproved(taskID, approved); err != nil {
				return actool.Errorf("保存清理审批失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{
				"task_id": taskID, "cleanup_approved": approved, "reason": a.Reason,
			})
		})
}
