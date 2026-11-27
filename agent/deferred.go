package agent

import (
	"encoding/json"
	"strings"

	"github.com/Autumn-27/norma/llm"
	actool "github.com/Autumn-27/norma/tool"
)

// deferredSystem builds an agent's system-prompt segments and cache boundary from
// its DeferredInfo. When globally-available MCP tools are present, their names + a
// "prefer core tools" instruction render into a <available-deferred-tools> block
// placed as the LAST system-prompt segment, with DynamicBoundary set so the whole
// (session-fixed) system prompt — including the block — is cached (design doc
// §2.1 / C1). Skill-gated MCP names are NOT in this block; they surface when their
// skill loads. Returns a single plain segment + boundary 0 when there is no global
// block to add.
func deferredSystem(sysText string, def DeferredInfo) (system []string, boundary int) {
	sysText += def.FindingGuidance + def.CaseGuidance + def.IntelligenceGuidance + def.NdayGuidance
	system = []string{sysText}
	if block := actool.RenderDeferredToolsBlock(def.GlobalNames); block != "" {
		system = append(system, block)
	}
	// The generic deferred-tools block tells the model to prefer bash/curl for
	// HTTP. CTF-PENTEST's specialized tools are the opposite: for authorized
	// targets they are the required recon path. Append this AFTER the generic
	// block so it overrides that priority, and gate it on globally visible
	// (not skill-gated) pentest tools.
	if hasGlobalPentestTools(def.GlobalNames) {
		system = append(system, pentestToolsPolicy)
	}
	if len(system) == 1 {
		return system, 0
	}
	boundary = len(system) // b >= len → whole system prompt cached (SDK guard)
	return system, boundary
}

func hasGlobalPentestTools(names []string) bool {
	for _, name := range names {
		bare := name
		if i := strings.LastIndex(bare, "__"); i >= 0 {
			bare = bare[i+2:]
		}
		if strings.HasPrefix(bare, "pentest_") {
			return true
		}
	}
	return false
}

const pentestToolsPolicy = `<pentest-tools-policy>
本会话已接入 CTF-PENTEST 专用渗透工具（available-deferred-tools 中以 pentest_ 开头的工具）。对用户已授权的目标做 Web/服务侦察时，这些工具优先于 Bash/curl；上面通用提示中的“bash/curl for HTTP”不适用于本平台的渗透工具。
- 目录枚举是 Web 目标侦察的必做步骤：除非用户明确禁止或操作约束不允许，确认目标是 HTTP/Web 后，必须调用 pentest_dir_enum。不要因为首页简单、只有一个功能或初步 curl 没发现链接就跳过。先用 builtin 字典快速扫描，再根据指纹/DOM 线索选择更合适的字典与扩展名，并查看结果中的备注/标签。
- HTTP 响应头、Web 指纹、JS 接口提取、子域名枚举、端口扫描分别使用 pentest_http_headers、pentest_web_fingerprint、pentest_jsfinder、pentest_subdomain_enum、pentest_port_scan；不要用 Bash/curl 重复这些基础侦察。
- 这些工具是 deferred：先从 available-deferred-tools 取完整名称，用 SearchExtraTools 查询 schema，再用 ExecuteExtraTool 调用；长任务用 pentest_get_job 轮询，不要用 sleep 空等。
- Bash/curl 只用于专用工具未覆盖的协议细节、特殊 payload，或专用工具失败后的补充验证；跳过专用工具时必须在回复中说明原因。
- 即使你的角色是平台操作助手而不亲自渗透：用户要求直接检查某个目标时，也要先用上述工具完成基础侦察，或 spawn_task 交给渗透任务；不要只跑几条 curl 就进入利用或下结论。
</pentest-tools-policy>`

// seedUnlockFromHistory replays prior Skill() invocations in the conversation so
// their skill-gated MCPs are re-unlocked on a resumed session (design doc C2). The
// main agent builds a fresh session each turn; its in-memory unlock set would
// otherwise reset, leaving the model able to see a skill-revealed tool name yet
// unable to call it. No-op when unlockSkill is nil (no deferred tools).
func seedUnlockFromHistory(msgs []llm.Message, unlockSkill func(string)) {
	if unlockSkill == nil {
		return
	}
	for _, m := range msgs {
		for _, b := range m.ToolUses() {
			if b.Name != "Skill" {
				continue
			}
			var in struct {
				Name string `json:"name"`
			}
			if json.Unmarshal(b.Input, &in) == nil && in.Name != "" {
				unlockSkill(in.Name)
			}
		}
	}
}
