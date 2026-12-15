package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/Quneice/CTF-PEA/agent"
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
		"search_all_worker_traces", "get_worker_trace", "get_recon_results", "list_companies",
		"register_network_segment", "list_network_map",
		"record_asset_intel", "list_asset_intel",
	},
	"vuln_test": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results", "list_companies",
		"report_finding", "register_network_segment", "list_network_map",
		"record_asset_intel", "list_asset_intel",
	},
	"exploit": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results", "list_companies",
		"report_finding", "record_intelligence", "register_network_segment", "register_pivot", "upsert_host_access",
		"list_network_map",
		"record_asset_intel", "list_asset_intel",
	},
	"privesc": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results", "list_companies",
		"report_finding", "record_intelligence", "register_network_segment", "upsert_host_access", "list_network_map",
	},
	"lateral": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "get_recon_results", "list_companies",
		"report_finding", "record_intelligence", "register_network_segment", "register_pivot",
		"close_pivot", "upsert_host_access", "list_network_map", "link_network_path",
	},
	"cleanup": {
		"record_fact", "insert_assets", "list_assets", "list_findings", "node_detail",
		"search_all_worker_traces", "get_worker_trace", "upsert_host_access", "close_pivot",
		"list_network_map",
	},
}

// phaseAgentMCPTools is the default Pentest Tools MCP tool visibility per phase.
// Tool names must match the sidecar's MCP names (docs/pentest-tools.md).
var phaseAgentMCPTools = map[string][]string{
	"recon": {
		"pentest_http_headers", "pentest_web_fingerprint", "pentest_dir_enum",
		"pentest_jsfinder", "pentest_subdomain_enum", "pentest_port_scan",
		"pentest_packer_fuzzer", "pentest_param_discover",
	},
	"vuln_test": {
		"pentest_http_headers", "pentest_web_fingerprint", "pentest_dir_enum",
		"pentest_param_discover",
		"pentest_sqlmap", "pentest_ssti_jinja2", "pentest_packer_fuzzer", "pentest_listener",
		"pentest_service_conn", "pentest_ftp_brute", "pentest_get_job", "pentest_cancel_job", "pentest_read_artifact",
		"pentest_ssti_angularjs", "pentest_ssti_django", "pentest_ssti_ejs",
		"pentest_ssti_erb", "pentest_ssti_fingerprint", "pentest_ssti_freemarker",
		"pentest_ssti_go", "pentest_ssti_groovy", "pentest_ssti_handlebars",
		"pentest_ssti_mako", "pentest_ssti_nunjucks", "pentest_ssti_pug",
		"pentest_ssti_razor", "pentest_ssti_slim", "pentest_ssti_smarty",
		"pentest_ssti_thymeleaf", "pentest_ssti_tornado", "pentest_ssti_twig",
		"pentest_ssti_velocity",
	},
	"exploit": {
		"pentest_jndi", "pentest_frp", "pentest_listener", "pentest_service_conn",
		"pentest_get_job", "pentest_cancel_job", "pentest_read_artifact",
	},
	"privesc": {
		"pentest_listener", "pentest_service_conn", "pentest_get_job", "pentest_read_artifact",
	},
	"lateral": {
		"pentest_frp", "pentest_listener", "pentest_port_scan", "pentest_service_conn",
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
	if err := s.refreshBuiltinToolSpecs(); err != nil {
		return err
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		return err
	}
	if err := s.seedPhaseAgentIntelTools(); err != nil {
		return err
	}
	if err := s.seedPhaseAgentCompanyTool(); err != nil {
		return err
	}
	if err := s.seedPhaseKnowledgeBases(); err != nil {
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
	const flag = "phase_agents_tool_bindings_v2" // v2: 内网资产登记工具（分段/跳板）覆盖验证/利用/提权阶段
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

// seedPhaseKnowledgeBases writes one generated index skill per phase. The file
// is only created when missing, so a user can edit it without it being
// overwritten on the next boot. The flag is not burned if no skill dir exists.
func (s *Server) seedPhaseKnowledgeBases() error {
	const flag = "phase_agents_skill_kb_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	if s.skillDir == "" {
		return nil
	}
	for _, phase := range agent.PhaseOrder {
		kb := agent.PhaseKBName(phase)
		if kb == "" {
			continue
		}
		path := filepath.Join(s.skillDir, kb, "SKILL.md")
		if _, err := os.Stat(path); err == nil {
			continue // user's copy wins
		}
		md := agent.PhaseKBMarkdown(phase)
		if md == "" {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, []byte(md), 0o644); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// seedPhaseAgentSkills binds the full phase skill catalog to the phase agents.
// Shared-bucket skills are granted to every phase. It is insert-if-absent, so a
// user's later toggle-off is never resurrected; the v2 flag lets existing DBs
// receive the expanded catalog once.
func (s *Server) seedPhaseAgentSkills() error {
	const flag = "phase_agents_skills_v2"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	for phase, skills := range agent.PhaseSkillCatalog {
		targets := []string{phase}
		if phase == agent.PhaseShared {
			targets = agent.PhaseAgentKeys
		}
		for _, key := range targets {
			a, err := s.m.pg.GetAgentByKey(key)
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

// refreshBuiltinToolSpecs upgrades model-facing descriptions/schemas that were
// seeded into existing DBs before a tool's behavior changed. It only touches
// rows whose stored description still contains the known old marker, so user
// edits are preserved.
func (s *Server) refreshBuiltinToolSpecs() error {
	seeds := map[string]agent.ToolSeed{}
	for _, sd := range agent.BuiltinToolSeeds() {
		seeds[sd.Key] = sd
	}
	specs := []struct {
		key        string
		oldMarkers []string
	}{
		{key: "list_assets", oldMarkers: []string{
			"port/status_code/company_id(整数)。",       // 初始版本
			"可用 list_companies 查看本任务可见企业。", // 中间版本
		}},
		{key: "list_companies", oldMarkers: []string{
			"可选 search 按公司名模糊过滤(不区分大小写)，留空返回全部。", // 初始版本
			"search 留空只返回本任务可见企业。",                       // 中间版本
		}},
		{key: "record_asset_intel", oldMarkers: []string{
			"记录一条结构化情报（手机号、邮箱、公司信息、敏感数据等），可关联资产。",
		}},
		{key: "list_asset_intel", oldMarkers: []string{
			"列出结构化情报（手机号、邮箱、公司信息、敏感数据等）。可按公司、任务、关联资产、状态过滤。",
		}},
	}
	for _, sp := range specs {
		sd, ok := seeds[sp.key]
		if !ok {
			continue
		}
		var desc string
		err := s.m.pg.QueryRow(`SELECT description FROM tools WHERE key=?1`, sp.key).Scan(&desc)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		matched := false
		for _, marker := range sp.oldMarkers {
			if strings.Contains(desc, marker) {
				matched = true
				break
			}
		}
		if !matched {
			continue // 用户改过或已是新描述
		}
		schema, err := json.Marshal(sd.Schema)
		if err != nil {
			return err
		}
		if _, err := s.m.pg.Exec(`UPDATE tools SET description=?1, schema=?2 WHERE key=?3`,
			sd.Desc, string(schema), sp.key); err != nil {
			return err
		}
	}
	return nil
}

// seedPhaseAgentIntelTools backfills the structured-intel record/read tools into
// existing phase-agent bindings. One-shot so later user unbinding sticks.
func (s *Server) seedPhaseAgentIntelTools() error {
	const flag = "phase_agents_intel_tools_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	keys := []string{"record_asset_intel", "list_asset_intel"}
	for _, phase := range []string{"recon", "vuln_test", "exploit"} {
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

// seedPhaseAgentCompanyTool backfills list_companies into phase agents created
// before company-name lookup was exposed to them. One-shot, like the intel bind.
func (s *Server) seedPhaseAgentCompanyTool() error {
	const flag = "phase_agents_company_tool_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	for _, phase := range []string{"recon", "vuln_test", "exploit", "privesc", "lateral"} {
		a, err := s.m.pg.GetAgentByKey(phase)
		if err != nil {
			return err
		}
		if a == nil {
			continue
		}
		if err := s.m.pg.AddAgentToToolBinding(phase, []string{"list_companies"}); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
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
	if err := s.ensurePhaseMCPGroupListener(); err != nil {
		return err
	}
	if err := s.ensurePhaseMCPGroupParamDiscover(); err != nil {
		return err
	}
	if err := s.ensurePhaseMCPGroupFTPBrute(); err != nil {
		return err
	}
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

// ensurePhaseMCPGroupListener adds the generic reverse-shell listener to
// existing phase groups created before that tool existed. It only runs once;
// user-edited filters are otherwise left alone.
func (s *Server) ensurePhaseMCPGroupListener() error {
	const flag = "phase_agents_mcp_groups_listener_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	rows, err := s.m.pg.ListMCP()
	if err != nil {
		return err
	}
	byName := map[string]*db.MCPServer{}
	for _, m := range rows {
		byName[m.Name] = m
	}
	for phase, defaults := range phaseAgentMCPTools {
		if !containsString(defaults, "pentest_listener") {
			continue
		}
		label := phaseAgentMCPGroupLabels[phase]
		if label == "" {
			label = phase
		}
		g := byName[pentestToolsMCPName+" · "+label]
		if g == nil || len(g.ToolFilter) == 0 || containsString(g.ToolFilter, "pentest_listener") {
			continue
		}
		g.ToolFilter = append(g.ToolFilter, "pentest_listener")
		if _, err := s.m.pg.SaveMCP(g); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// ensurePhaseMCPGroupParamDiscover appends the hidden-parameter discovery tool
// to phase groups seeded before that tool existed. Like the listener migration
// it runs once and leaves empty (unfiltered) groups alone.
func (s *Server) ensurePhaseMCPGroupParamDiscover() error {
	const flag = "phase_agents_mcp_groups_param_discover_v1"
	const tool = "pentest_param_discover"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	rows, err := s.m.pg.ListMCP()
	if err != nil {
		return err
	}
	byName := map[string]*db.MCPServer{}
	for _, m := range rows {
		byName[m.Name] = m
	}
	for phase, defaults := range phaseAgentMCPTools {
		if !containsString(defaults, tool) {
			continue
		}
		label := phaseAgentMCPGroupLabels[phase]
		if label == "" {
			label = phase
		}
		g := byName[pentestToolsMCPName+" · "+label]
		if g == nil || len(g.ToolFilter) == 0 || containsString(g.ToolFilter, tool) {
			continue
		}
		g.ToolFilter = append(g.ToolFilter, tool)
		if _, err := s.m.pg.SaveMCP(g); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

// ensurePhaseMCPGroupFTPBrute appends the FTP brute tool to phase groups seeded
// before that tool existed. One-shot; empty (unfiltered) groups stay untouched.
func (s *Server) ensurePhaseMCPGroupFTPBrute() error {
	const flag = "phase_agents_mcp_groups_ftp_brute_v1"
	const tool = "pentest_ftp_brute"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return nil
	}
	rows, err := s.m.pg.ListMCP()
	if err != nil {
		return err
	}
	byName := map[string]*db.MCPServer{}
	for _, m := range rows {
		byName[m.Name] = m
	}
	for phase, defaults := range phaseAgentMCPTools {
		if !containsString(defaults, tool) {
			continue
		}
		label := phaseAgentMCPGroupLabels[phase]
		if label == "" {
			label = phase
		}
		g := byName[pentestToolsMCPName+" · "+label]
		if g == nil || len(g.ToolFilter) == 0 || containsString(g.ToolFilter, tool) {
			continue
		}
		g.ToolFilter = append(g.ToolFilter, tool)
		if _, err := s.m.pg.SaveMCP(g); err != nil {
			return err
		}
	}
	return s.m.pg.SetSetting(flag, "true")
}

func containsString(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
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
