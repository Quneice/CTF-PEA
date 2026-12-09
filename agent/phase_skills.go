package agent

import (
	"fmt"
	"sort"
	"strings"
)

// Phase keys match the builtin phase agents. PhaseShared is not an agent: it
// groups skills that every phase may need (CTF/reverse/crypto/forensics/router).
const (
	PhaseRecon    = "recon"
	PhaseVulnTest = "vuln_test"
	PhaseExploit  = "exploit"
	PhasePrivesc  = "privesc"
	PhaseLateral  = "lateral"
	PhaseCleanup  = "cleanup"
	PhaseShared   = "shared"
)

// PhaseOrder is the display/seeding order.
var PhaseOrder = []string{
	PhaseRecon, PhaseVulnTest, PhaseExploit, PhasePrivesc, PhaseLateral, PhaseCleanup, PhaseShared,
}

// PhaseAgentKeys are the six actual phase agent keys (PhaseShared is a skill
// bucket, not an agent).
var PhaseAgentKeys = []string{
	PhaseRecon, PhaseVulnTest, PhaseExploit, PhasePrivesc, PhaseLateral, PhaseCleanup,
}

// PhaseSkillLabels maps phase key → Chinese label shown in prompts and the UI.
var PhaseSkillLabels = map[string]string{
	PhaseRecon:    "信息收集",
	PhaseVulnTest: "漏洞测试",
	PhaseExploit:  "漏洞利用",
	PhasePrivesc:  "权限提升",
	PhaseLateral:  "横向移动",
	PhaseCleanup:  "痕迹清理",
	PhaseShared:   "通用",
}

// PhaseSkillCatalog is the single source of truth for phase → skill directories.
// Every bundled skill under desktop/skills belongs to at least one bucket; the
// generated phase-*-kb index skills are included in their own phase.
var PhaseSkillCatalog = map[string][]string{
	PhaseRecon: {
		"phase-recon-kb",
		"recon-and-methodology", "recon-for-sec", "attack-surface-mapping",
		"api-recon", "api-recon-and-docs", "subdomain-takeover",
		"network-protocol-attacks", "insecure-source-code-management",
		"traffic-analysis-pcap", "ctf-osint", "scopesentry",
	},
	PhaseVulnTest: {
		"phase-vuln-test-kb",
		"injection-checking", "sqli-sql-injection", "xss-cross-site-scripting",
		"ssrf-server-side-request-forgery", "xxe-xml-external-entity",
		"ssti-server-side-template-injection", "cmdi-command-injection", "nosql-injection",
		"path-traversal-lfi", "upload-insecure-files", "file-access-vuln", "auth-sec",
		"authbypass-authentication-flaws", "api-sec", "api-auth-and-jwt-abuse",
		"api-authorization-and-bola", "idor-broken-object-authorization",
		"jwt-oauth-token-attacks", "oauth-oidc-misconfiguration",
		"saml-sso-assertion-attacks", "cors-cross-origin-misconfiguration",
		"csrf-cross-site-request-forgery", "clickjacking", "business-logic-vuln",
		"business-logic-vulnerabilities", "race-condition", "request-smuggling",
		"http-parameter-pollution", "http-host-header-attacks", "crlf-injection",
		"open-redirect", "web-cache-deception", "prototype-pollution",
		"prototype-pollution-advanced", "graphql-and-hidden-parameters", "websocket-security",
		"xslt-injection", "email-header-injection", "csv-formula-injection",
		"dependency-confusion", "waf-bypass-techniques", "ghost-bits-cast-attack",
		"401-403-bypass-techniques", "dangling-markup-injection", "csp-bypass-advanced",
		"dns-rebinding-attacks", "deserialization-insecure", "expression-language-injection",
		"http2-specific-attacks", "type-juggling", "unauthorized-access-common-services",
		"ai-ml-security", "llm-prompt-injection", "defi-attack-patterns",
		"smart-contract-vulnerabilities", "android-pentesting-tricks",
		"ios-pentesting-tricks", "mobile-ssl-pinning-bypass",
	},
	PhaseExploit: {
		"phase-exploit-kb",
		"reverse-shell-techniques", "deserialization-insecure", "jndi-injection",
		"expression-language-injection", "arbitrary-write-to-rce", "format-string-exploitation",
		"stack-overflow-and-rop", "heap-exploitation", "kernel-exploitation",
		"browser-exploitation-v8", "binary-protection-bypass", "container-escape-techniques",
		"sandbox-escape-techniques", "upload-insecure-files", "cmdi-command-injection",
		"ssrf-server-side-request-forgery", "macos-process-injection",
		"unauthorized-access-common-services",
	},
	PhasePrivesc: {
		"phase-privesc-kb",
		"linux-privilege-escalation", "windows-privilege-escalation", "linux-security-bypass",
		"windows-av-evasion", "kernel-exploitation", "container-escape-techniques",
		"active-directory-certificate-services", "active-directory-kerberos-attacks",
		"active-directory-acl-abuse", "macos-security-bypass", "macos-process-injection",
		"android-pentesting-tricks",
	},
	PhaseLateral: {
		"phase-lateral-kb",
		"linux-lateral-movement", "windows-lateral-movement", "tunneling-and-pivoting",
		"ntlm-relay-coercion", "active-directory-acl-abuse",
		"active-directory-kerberos-attacks", "kubernetes-pentesting",
		"network-protocol-attacks", "reverse-shell-techniques",
	},
	PhaseCleanup: {
		"phase-cleanup-kb",
		"pentest-cleanup",
	},
	PhaseShared: {
		"hack", "solve-challenge", "ctf-similar-search", "ctf-writeup",
		"ctf-web", "ctf-pwn", "ctf-reverse", "ctf-crypto", "ctf-forensics",
		"ctf-misc", "ctf-malware", "ctf-ai-ml",
		"anti-debugging-techniques", "code-obfuscation-deobfuscation",
		"symbolic-execution-tools", "vm-and-bytecode-reverse",
		"classical-cipher-analysis", "hash-attack-techniques", "lattice-crypto-attacks",
		"rsa-attack-techniques", "symmetric-cipher-attacks",
		"memory-forensics-volatility", "steganography-techniques", "playwright-cli",
	},
}

// phaseKBName maps a phase key to the generated knowledge-base index skill.
var phaseKBName = map[string]string{
	PhaseRecon:    "phase-recon-kb",
	PhaseVulnTest: "phase-vuln-test-kb",
	PhaseExploit:  "phase-exploit-kb",
	PhasePrivesc:  "phase-privesc-kb",
	PhaseLateral:  "phase-lateral-kb",
	PhaseCleanup:  "phase-cleanup-kb",
}

// PhaseKBName returns the generated index skill name for a phase ("" for shared).
func PhaseKBName(phase string) string { return phaseKBName[phase] }

// PhasesForSkill returns every phase bucket containing the skill, in PhaseOrder.
func PhasesForSkill(skill string) []string {
	var out []string
	for _, phase := range PhaseOrder {
		for _, s := range PhaseSkillCatalog[phase] {
			if s == skill {
				out = append(out, phase)
				break
			}
		}
	}
	return out
}

// PhaseSkillPolicy builds the system-prompt block that makes a phase worker load
// its knowledge base before acting. visible is the actual per-agent skill list
// (agent_skill_visibility joined with the filesystem), so a user toggle-off is
// reflected here. Empty visible = no Skill tool = no policy.
func PhaseSkillPolicy(agentKey string, visible []string) string {
	if len(visible) == 0 {
		return ""
	}
	names := append([]string(nil), visible...)
	sort.Strings(names)
	label := PhaseSkillLabels[agentKey]
	if label == "" {
		return genericSkillPolicy(names)
	}

	kb := PhaseKBName(agentKey)
	entry := ""
	if containsName(names, kb) {
		entry = kb
	} else if len(names) > 0 {
		entry = names[0]
	}

	var b strings.Builder
	b.WriteString(`<phase-knowledge-base phase="`)
	b.WriteString(agentKey)
	b.WriteString("\">\n本阶段（")
	b.WriteString(label)
	b.WriteString("）配有独立知识库。当前可见技能：\n")
	b.WriteString(skillNameLines(names, 40))
	b.WriteString("\n执行要求：\n")
	if entry != "" {
		b.WriteString("1. 开始本意图后的第一个工具动作调用 Skill(\"")
		b.WriteString(entry)
		b.WriteString("\")")
		if entry == kb {
			b.WriteString("，按索引选择本意图最相关的方法")
		}
		b.WriteString("；如果该技能不可用，改为调用与意图最匹配的具体技能。\n")
	}
	b.WriteString("2. 在执行具体技术动作前先加载对应技能，按技能里的检查清单和命令执行，不要只凭通用知识直接开打。\n")
	b.WriteString("3. 每次 intent 至少加载一个技能；确实没有匹配项时，在总结里说明“无匹配技能”及原因。\n")
	b.WriteString("4. 技能是指导不是目标：仍严格遵守本阶段边界、意图范围和操作约束。\n")
	b.WriteString("</phase-knowledge-base>")
	return b.String()
}

func genericSkillPolicy(names []string) string {
	var b strings.Builder
	b.WriteString("<skill-usage-policy>\n当前可见技能：\n")
	b.WriteString(skillNameLines(names, 24))
	b.WriteString("\n任务与某项技能匹配时，先用 Skill(\"技能名\") 加载它的流程/检查清单，再开始执行；不要只凭记忆直接操作。\n</skill-usage-policy>")
	return b.String()
}

func skillNameLines(names []string, max int) string {
	var b strings.Builder
	for i, name := range names {
		if i >= max {
			fmt.Fprintf(&b, "- …另有 %d 个技能，完整列表见 Skill 工具\n", len(names)-max)
			break
		}
		b.WriteString("- `")
		b.WriteString(name)
		b.WriteString("`\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func containsName(names []string, want string) bool {
	for _, n := range names {
		if n == want {
			return true
		}
	}
	return false
}

// phaseBoundary is the short boundary text embedded in each generated KB index.
var phaseBoundary = map[string]string{
	PhaseRecon:    "只做信息收集：外部攻击面、指纹、入口、参数、子域、端口和可达服务；不验证/利用/提权/横向。",
	PhaseVulnTest: "只验证漏洞是否真实可触发并给出复现证据；不建立访问、不持久化、不提权、不横向。",
	PhaseExploit:  "只利用已确认漏洞/事实获取访问，并登记 host_access/pivot；不做计划外横向、不提权、不清理。",
	PhasePrivesc:  "只在已有 active host_access 的主机上提升权限；不横向、不改目标业务配置、不删日志。",
	PhaseLateral:  "只经已登记的 pivot/access 扩张内网可达面；先登记资产与路径，不做无关漏洞挖掘。",
	PhaseCleanup:  "只回收本平台/本次测试自己产生的东西；不碰目标日志/审计/取证数据，不伪造时间戳。",
}

// PhaseKBMarkdown renders the generated SKILL.md for a phase knowledge base.
// Server seeding writes it only when the skill directory does not exist yet, so
// a user's edits are never overwritten.
func PhaseKBMarkdown(phase string) string {
	label := PhaseSkillLabels[phase]
	kb := PhaseKBName(phase)
	if kb == "" || label == "" {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "---\nname: %s\ndescription: %s阶段知识库索引：按意图加载本阶段具体技能后再执行。\n---\n\n", kb, label)
	fmt.Fprintf(&b, "# %s阶段知识库\n\n", label)
	if boundary := phaseBoundary[phase]; boundary != "" {
		b.WriteString(boundary)
		b.WriteString("\n\n")
	}
	b.WriteString("## 本阶段技能索引\n\n")
	for _, s := range PhaseSkillCatalog[phase] {
		if s == kb {
			continue
		}
		fmt.Fprintf(&b, "- `%s`\n", s)
	}
	b.WriteString("\n## 通用技能（所有阶段可用）\n\n")
	for _, s := range PhaseSkillCatalog[PhaseShared] {
		fmt.Fprintf(&b, "- `%s`\n", s)
	}
	b.WriteString("\n## 使用方式\n\n")
	b.WriteString("1. 根据当前 intent 的目标，从上面选择 1-2 个最相关的技能。\n")
	b.WriteString("2. 调用 `Skill(\"技能名\")` 加载完整方法、检查清单和命令示例，再开始执行。\n")
	b.WriteString("3. 不要把本索引当成操作手册；具体 payload/命令以加载后的技能内容为准。\n")
	b.WriteString("4. 严格执行阶段边界；越界线索写回 fact 交给规划者。\n")
	return b.String()
}
