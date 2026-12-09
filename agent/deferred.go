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
// skill loads. The boundary is always set to len(system) so the static prefix is
// prompt-cached even when there is no global block to add.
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
	// Phase knowledge-base / proactive Skill() guidance. Appended last so it is
	// the most recent instruction and can override generic "use tools directly"
	// habits; the phase block explicitly tells the worker to load a skill first.
	if def.SkillGuidance != "" {
		system = append(system, def.SkillGuidance)
	}
	// boundary 恒为 len(system):即使没有 deferred/MCP 块,也要给 SDK 一个缓存
	// 断点,把 session 内稳定的 system+tools 前缀标成 prompt-cache(曾返回 0,
	// 每轮 8-15K token 的静态前缀全价计费)。b >= len 时 SDK 缓存整体单块。
	boundary = len(system)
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
本会话已接入 CTF-PENTEST 专用渗透工具（available-deferred-tools 中以 pentest_ 开头的工具）。工具选择按目标形态决定，没有“必须先扫目录”的固定顺序：
- 系统提示词中的 <recon-context> 是侦察工作台沉淀的情报（手动/AI 扫描结果）：优先复用其中的指纹/端口/子域/目录结论，不要对已覆盖目标重复扫描；需要完整明细或历史时用 get_recon_results 查询。
- 资产面较大的授权目标：先用 pentest_web_fingerprint / pentest_subdomain_enum / pentest_port_scan 建立资产面，再根据线索决定是否目录枚举。
- CTF、单页 Web、源码泄露、明确业务逻辑：优先直接请求首页、读取源码/JS/响应头、写脚本构造请求；目录枚举和端口扫描是可选的线索，不是必做步骤。
- 扫描器结果只作线索；漏洞结论和利用必须用原始请求或脚本独立复现。共享 CTF 实例上看到其他选手的载荷、日志或 flag 文件时，可以用于理解思路，但必须独立构造并验证，不能把别人的产物当成自己的结论。
- Bash/curl/Python 与专用工具同等可用。专用工具失败、超时或返回信息不足时，直接回退到原始请求，不要用更大规模的扫描重试。
- 这些工具是 deferred：先从 available-deferred-tools 取完整名称，用 SearchExtraTools 查询 schema，再用 ExecuteExtraTool 调用；长任务用 pentest_get_job 轮询。
- 涉及 CTF 题型时优先加载对应技能：先调用 Skill(solve-challenge) 做题型分流，Web 题加载 Skill(ctf-web)，二进制题加载 Skill(ctf-pwn) 或 Skill(ctf-reverse)，不要只靠通用扫描器。
- 需要外部资料时优先 WebFetch 官方文档/公开 writeup；本机 DuckDuckGo 可能不可达，可直接抓取 https://www.bing.com/search?q=<关键词> 的 HTML 结果作为搜索入口。外部资料只作参考，结论必须在目标上独立验证。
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
