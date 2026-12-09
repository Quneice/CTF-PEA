package server

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"

	"github.com/Quneice/CTF-PEA/db"
)

// 本文件把 6 个阶段 agent 的默认工具/技能/清理技能播种到 DB 和磁盘。
// 所有播种都是一次性 + flag 守卫：用户后续的增删改不会被重启复活。
// 见 docs/superpowers/specs/2026-12-09-phase-agents-and-internal-network-design.md §4.5/§4.6/§7。

// settingPhaseAgentsEnabled is the platform-wide switch for intent phase routing.
const settingPhaseAgentsEnabled = "phase_agents_enabled"

// settingPhaseAgentsStrict blocks (instead of falling back to the generic worker)
// when an intent names a phase whose agent is unavailable.
const settingPhaseAgentsStrict = "phase_agents_strict"

// phaseAgentToolKeys 是阶段 agent 的内置工具默认绑定（tools.agents）。
// 与 toolcatalog.go 的 builtinToolsByAgent 保持一致；这里用 key 列表是为了给
// 老库做 AddAgentToToolBinding 迁移（新库由 BuiltinToolSeeds 直接写入）。
var phaseAgentToolKeys = map[string][]string{
	"recon": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results",
		"register_network_segment", "list_network_map",
	},
	"vuln_test": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results",
		"report_finding", "list_network_map",
	},
	"exploit": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results",
		"report_finding", "record_intelligence", "register_pivot", "upsert_host_access",
		"list_network_map",
	},
	"privesc": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results",
		"report_finding", "record_intelligence", "upsert_host_access", "list_network_map",
	},
	"lateral": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results",
		"report_finding", "record_intelligence", "register_network_segment", "register_pivot",
		"close_pivot", "upsert_host_access", "list_network_map", "link_network_path",
	},
	"cleanup": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "upsert_host_access", "close_pivot",
		"list_network_map",
	},
}

// phaseAgentSkillVisibility 是阶段 agent 的默认技能可见性（agent_skill_visibility）。
// 技能目录名必须与 desktop/skills 下的目录名一致；一个技能可以跨阶段共享。
var phaseAgentSkillVisibility = map[string][]string{
	"recon": {
		"recon-and-methodology", "recon-for-sec", "attack-surface-mapping", "api-recon",
		"api-recon-and-docs", "subdomain-takeover", "network-protocol-attacks",
		"insecure-source-code-management", "traffic-analysis-pcap",
	},
	"vuln_test": {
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
	},
	"exploit": {
		"reverse-shell-techniques", "deserialization-insecure", "jndi-injection",
		"expression-language-injection", "arbitrary-write-to-rce", "format-string-exploitation",
		"stack-overflow-and-rop", "heap-exploitation", "kernel-exploitation",
		"browser-exploitation-v8", "binary-protection-bypass", "container-escape-techniques",
		"sandbox-escape-techniques", "upload-insecure-files", "cmdi-command-injection",
		"ssrf-server-side-request-forgery",
	},
	"privesc": {
		"linux-privilege-escalation", "windows-privilege-escalation", "linux-security-bypass",
		"windows-av-evasion", "kernel-exploitation", "container-escape-techniques",
		"active-directory-certificate-services", "active-directory-kerberos-attacks",
		"active-directory-acl-abuse", "macos-security-bypass",
	},
	"lateral": {
		"linux-lateral-movement", "windows-lateral-movement", "tunneling-and-pivoting",
		"ntlm-relay-coercion", "active-directory-acl-abuse",
		"active-directory-kerberos-attacks", "kubernetes-pentesting",
		"network-protocol-attacks", "reverse-shell-techniques",
	},
	"cleanup": {"pentest-cleanup"},
}

// phaseAgentMCPTools is the default Pentest Tools MCP tool visibility per phase.
// Tool names must match the sidecar's MCP names (docs/pentest-tools.md).
var phaseAgentMCPTools = map[string][]string{
	"recon": {
		"pentest_http_headers", "pentest_web_fingerprint", "pentest_dir_enum",
		"pentest_jsfinder", "pentest_subdomain_enum", "pentest_port_scan",
		"pentest_packer_fuzzer",
	},
	"vuln_test": {
		"pentest_http_headers", "pentest_web_fingerprint", "pentest_dir_enum",
		"pentest_sqlmap", "pentest_ssti_jinja2", "pentest_packer_fuzzer",
		"pentest_service_conn", "pentest_get_job", "pentest_cancel_job", "pentest_read_artifact",
		"pentest_ssti_angularjs", "pentest_ssti_django", "pentest_ssti_ejs",
		"pentest_ssti_erb", "pentest_ssti_fingerprint", "pentest_ssti_freemarker",
		"pentest_ssti_go", "pentest_ssti_groovy", "pentest_ssti_handlebars",
		"pentest_ssti_mako", "pentest_ssti_nunjucks", "pentest_ssti_pug",
		"pentest_ssti_razor", "pentest_ssti_slim", "pentest_ssti_smarty",
		"pentest_ssti_thymeleaf", "pentest_ssti_tornado", "pentest_ssti_twig",
		"pentest_ssti_velocity",
	},
	"exploit": {
		"pentest_jndi", "pentest_frp", "pentest_service_conn",
		"pentest_get_job", "pentest_cancel_job", "pentest_read_artifact",
	},
	"privesc": {
		"pentest_service_conn", "pentest_get_job", "pentest_read_artifact",
	},
	"lateral": {
		"pentest_frp", "pentest_port_scan", "pentest_service_conn",
		"pentest_get_job", "pentest_cancel_job", "pentest_read_artifact",
	},
	"cleanup": {
		"pentest_frp", "pentest_get_job", "pentest_read_artifact",
	},
}

// seedPhaseAgents runs the one-shot phase-agent seeds. Called from server.New
// after the builtin tool/skill catalogs are wired.
func (s *Server) seedPhaseAgents() error {
	if s == nil || s.m == nil || s.m.pg == nil {
		return nil
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		return err
	}
	if err := s.seedPhaseAgentSkills(); err != nil {
		return err
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		return err
	}
	if err := s.seedCleanupApprovalTool(); err != nil {
		return err
	}
	return s.seedCleanupSkill()
}

// seedCleanupApprovalTool seeds the main agent's one-shot cleanup approval tool
// and binds it only to mainagent.
func (s *Server) seedCleanupApprovalTool() error {
	const flag = "phase_cleanup_approval_tool_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	tool := s.toolApproveCleanup()
	schema, _ := json.Marshal(tool.InputSchema())
	if err := s.m.pg.SeedTool(tool.Name(), tool.Description(), schema, json.RawMessage(`["mainagent"]`)); err != nil {
		return err
	}
	if err := s.m.pg.AddAgentToToolBinding("mainagent", []string{tool.Name()}); err != nil {
		return err
	}
	return s.m.pg.SetSetting(flag, "true")
}

// seedPhaseAgentToolBindings backfills tools.agents for existing DBs. Fresh DBs
// already get the same bindings from BuiltinToolSeeds.
func (s *Server) seedPhaseAgentToolBindings() error {
	const flag = "phase_agents_tool_bindings_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	for phase, keys := range phaseAgentToolKeys {
		a, err := s.m.pg.GetAgentByKey(phase)
		if err != nil {
			return err
		}
		if a == nil {
			continue
		}
		if err := s.m.pg.AddAgentToToolBinding(phase, keys); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// seedPhaseAgentSkills binds the shipped skill directories to their phases. It
// is insert-if-absent, so a user's later toggle-off is never resurrected.
func (s *Server) seedPhaseAgentSkills() error {
	const flag = "phase_agents_skills_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	for phase, skills := range phaseAgentSkillVisibility {
		a, err := s.m.pg.GetAgentByKey(phase)
		if err != nil {
			return err
		}
		if a == nil {
			continue
		}
		for _, skill := range skills {
			if err := s.m.pg.SeedAgentSkillVisibilityIfAbsent(a.ID, skill); err != nil {
				return err
			}
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// phaseCleanupSkillMD is the bundled cleanup skill. It deliberately excludes
// log wiping / timestamp forgery / anti-forensics: cleanup only removes what
// this engagement's own tooling created.
const phaseCleanupSkillMD = `---
name: pentest-cleanup
description: 授权渗透测试收尾清理：只回收本平台/本次测试产生的文件、账号、服务与隧道，不碰目标日志/审计/取证数据。
---

# 渗透测试痕迹清理（本平台产物）

## 适用范围

只清理本平台、本次测试自己产生的东西：

- 上传的文件、webshell、临时脚本、工具二进制、测试数据；
- 本平台创建的临时账号、计划任务、服务、启动项；
- 本任务建立的 FRP/端口转发/SOCKS/反向代理隧道；
- 被测试改动的配置（恢复原值）。

## 绝对禁止

- 删除/篡改目标日志、审计记录、取证数据；
- 伪造时间戳或清除与本次测试无关的内容；
- 在未获得清理审批时自行执行清理。

## 流程

1. 读 list_network_map 盘点本任务的 pivots / accesses。
2. 对每个 FRP 隧道执行 ` + "`pentest_frp`" + ` 的 stop_frps，再 close_pivot。
3. 删除本平台上传的文件/webshell、临时账号、计划任务、服务。
4. 恢复被改配置；不确定归属的保留并写进残留清单。
5. 把 host_access 标 closed/lost，record_fact 记录每条动作和结果。
6. 输出：已清理、保留原因、残留风险。

## 证据

每条清理动作保留命令与输出；无法清理的说明原因，不假装清理完成。
`

// seedCleanupSkill writes the cleanup skill only when the directory has no
// SKILL.md. Existing user-edited skills are never overwritten.
func (s *Server) seedCleanupSkill() error {
	const flag = "phase_agents_cleanup_skill_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	if s.skillDir == "" {
		return nil // no skill dir configured; do not burn the one-shot flag
	}
	path := filepath.Join(s.skillDir, "pentest-cleanup", "SKILL.md")
	if _, err := os.Stat(path); err == nil {
		return s.m.pg.SetSetting(flag, "true")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(phaseCleanupSkillMD), 0o644); err != nil {
		return err
	}
	return s.m.pg.SetSetting(flag, "true")
}

// phaseAgentMCPGroupLabels names the per-phase MCP server entries. They all point
// at the same Pentest Tools endpoint but expose only the phase's tool subset.
var phaseAgentMCPGroupLabels = map[string]string{
	"recon": "信息收集", "vuln_test": "漏洞测试", "exploit": "漏洞利用",
	"privesc": "权限提升", "lateral": "横向移动", "cleanup": "痕迹清理",
}

// seedPhaseAgentMCPGroups splits the single Pentest Tools MCP into one server
// entry per phase, each with a tool_filter. This gives real per-server
// separation in the MCP UI (instead of hiding tools inside one shared server).
func (s *Server) seedPhaseAgentMCPGroups() error {
	const flag = "phase_agents_mcp_groups_v1"
	rows, err := s.m.pg.ListMCP()
	if err != nil {
		return err
	}
	var main *db.MCPServer
	for _, m := range rows {
		if m.Name == pentestToolsMCPName {
			main = m
			break
		}
	}
	if main == nil {
		return nil // sidecar not registered yet; retry next startup / EnsurePentestToolsMCP
	}
	byName := map[string]*db.MCPServer{}
	for _, m := range rows {
		byName[m.Name] = m
	}
	// The sidecar listens on a fresh port each boot; keep existing group rows
	// pointed at the current main endpoint even after the one-shot seed flag is set.
	s.syncPhaseMCPGroupEndpoints(main, byName)
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	for phase, tools := range phaseAgentMCPTools {
		label := phaseAgentMCPGroupLabels[phase]
		if label == "" {
			label = phase
		}
		name := pentestToolsMCPName + " · " + label
		groupID := int64(0)
		if existing := byName[name]; existing != nil {
			groupID = existing.ID
		} else {
			groupID, err = s.m.pg.SaveMCP(&db.MCPServer{
				Name: name, Transport: main.Transport, Command: main.Command,
				Args: main.Args, Env: main.Env, URL: main.URL, Enabled: main.Enabled,
				Insecure: main.Insecure, ToolFilter: tools,
			})
			if err != nil {
				return err
			}
		}
		a, err := s.m.pg.GetAgentByKey(phase)
		if err != nil {
			return err
		}
		if a == nil {
			continue
		}
		// Remove the old shared-server visibility (including per-tool rows) so
		// the phase agent only sees its group entry.
		if _, err := s.m.pg.Exec(`DELETE FROM agent_visibility
WHERE agent_id=?1 AND resource_kind='mcp' AND resource_id=?2`, a.ID, main.ID); err != nil {
			return err
		}
		if err := s.m.pg.ToggleVisibility(a.ID, "mcp", groupID, true); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// syncPhaseMCPGroupEndpoints follows the main Pentest Tools endpoint (URL, args,
// env, transport) while preserving each group's user-edited tool_filter.
func (s *Server) syncPhaseMCPGroupEndpoints(main *db.MCPServer, byName map[string]*db.MCPServer) {
	for phase := range phaseAgentMCPTools {
		label := phaseAgentMCPGroupLabels[phase]
		if label == "" {
			label = phase
		}
		g := byName[pentestToolsMCPName+" · "+label]
		if g == nil || g.ID == main.ID {
			continue
		}
		if g.Transport == main.Transport && g.Command == main.Command &&
			string(g.Args) == string(main.Args) && string(g.Env) == string(main.Env) &&
			g.URL == main.URL && g.Insecure == main.Insecure {
			continue
		}
		g.Transport, g.Command = main.Transport, main.Command
		g.Args, g.Env = main.Args, main.Env
		g.URL, g.Insecure = main.URL, main.Insecure
		if _, err := s.m.pg.SaveMCP(g); err != nil {
			log.Printf("[phase] 同步 MCP 分组 %s 失败: %v", g.Name, err)
		}
	}
}
