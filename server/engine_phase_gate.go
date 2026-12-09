package server

import (
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

// phaseGateEnabled reports whether phase preconditions are enforced. Default on;
// the setting exists so operators can temporarily disable the gate.
func (e *Engine) phaseGateEnabled() bool {
	if e == nil || e.m == nil || e.m.pg == nil {
		return true
	}
	return e.m.pg.GetBool("phase_preconditions_enabled", true)
}

func taskIDOf(t *Task) int64 {
	if t == nil {
		return 0
	}
	id, _ := strconv.ParseInt(t.ID, 10, 64)
	return id
}

func intentAssetIDsFromPayload(n *db.Node) []int64 {
	if n == nil || len(n.Payload) == 0 {
		return nil
	}
	var p struct {
		AssetIDs []int64 `json:"asset_ids"`
	}
	if err := json.Unmarshal(n.Payload, &p); err != nil {
		return nil
	}
	return p.AssetIDs
}

func nodeConfidence(n *db.Node) string {
	if n == nil || len(n.Payload) == 0 {
		return ""
	}
	var p struct {
		Confidence string `json:"confidence"`
	}
	_ = json.Unmarshal(n.Payload, &p)
	return p.Confidence
}

func (e *Engine) dependsOnExploitDone(t *Task, intent *db.Node) bool {
	var p struct {
		DependsOn []int64 `json:"depends_on"`
	}
	if err := json.Unmarshal(intent.Payload, &p); err != nil {
		return false
	}
	for _, id := range p.DependsOn {
		n, err := t.Store.GetNode(id)
		if err == nil && n != nil && n.State == "done" && phaseOfIntent(n) == "exploit" {
			return true
		}
	}
	return false
}

// checkPhasePreconditions enforces the phase handoff contract before an intent
// runs. It returns a human-readable reason when the intent must be blocked.
func (e *Engine) checkPhasePreconditions(t *Task, intent *db.Node) error {
	if intent == nil || !e.phaseGateEnabled() {
		return nil
	}
	// The platform-wide phase switch promises a full return to pre-phase
	// behavior; it must disable the gate too, not only routing.
	if agent.PhaseAgentsEnabled == nil || !agent.PhaseAgentsEnabled() {
		return nil
	}
	switch phaseOfIntent(intent) {
	case "", "recon", "vuln_test":
		return nil
	case "exploit":
		parents, err := t.Store.ParentKnowledge(intent.ID)
		if err != nil {
			return fmt.Errorf("读取意图前置失败: %w", err)
		}
		for _, p := range parents {
			if p.Kind == db.KindFinding {
				return nil
			}
			if p.Kind == db.KindFact && nodeConfidence(p) == "observed" {
				return nil
			}
		}
		return fmt.Errorf("exploit 需要锚定 confirmed finding 或 observed fact；当前意图没有满足的前置")
	case "privesc":
		if e.m == nil || e.m.assets == nil {
			return fmt.Errorf("privesc 需要资产存储，当前不可用")
		}
		ok, err := e.m.assets.Network().ActiveAccessExists(taskIDOf(t), intentAssetIDsFromPayload(intent))
		if err != nil {
			return fmt.Errorf("读取主机访问状态失败: %w", err)
		}
		if ok || e.dependsOnExploitDone(t, intent) {
			return nil
		}
		return fmt.Errorf("privesc 需要 active host_access（或已完成的前置 exploit 意图）")
	case "lateral":
		if e.m == nil || e.m.assets == nil {
			return fmt.Errorf("lateral 需要资产存储，当前不可用")
		}
		taskID := taskIDOf(t)
		pivot, err := e.m.assets.Network().ActivePivotExists(taskID)
		if err != nil {
			return fmt.Errorf("读取跳板状态失败: %w", err)
		}
		if pivot {
			return nil
		}
		access, err := e.m.assets.Network().ActiveAccessExists(taskID, nil)
		if err != nil {
			return fmt.Errorf("读取主机访问状态失败: %w", err)
		}
		if access {
			return nil
		}
		return fmt.Errorf("lateral 需要 active pivot 或 active host_access")
	case "cleanup":
		if intent.Origin != "human" {
			return fmt.Errorf("cleanup 只能由人/主 agent 显式发起")
		}
		if e.m == nil || e.m.pg == nil {
			return fmt.Errorf("cleanup 审批不可用：数据库未就绪")
		}
		ok, err := e.m.pg.ConsumeTaskCleanupApproved(taskIDOf(t))
		if err != nil {
			return fmt.Errorf("读取清理审批失败: %w", err)
		}
		if !ok {
			return fmt.Errorf("cleanup 需要一次性人工审批（approve_cleanup）")
		}
		return nil
	default:
		return nil
	}
}
