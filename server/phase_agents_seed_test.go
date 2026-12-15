package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Autumn-27/norma/skill"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

func newPhaseSeedServer(t *testing.T) (*Server, *db.DB, string) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "phase-seed.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	skillDir := t.TempDir()
	s := &Server{m: &Manager{pg: d}, skillDir: skillDir}
	return s, d, skillDir
}

func TestSeedPhaseAgentToolBindingsIdempotent(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := d.SeedTool("record_fact", "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := d.SeedTool("report_finding", "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	var raw []byte
	if err := d.QueryRow(`SELECT agents FROM tools WHERE key='record_fact'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var agents []string
	if err := json.Unmarshal(raw, &agents); err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, a := range agents {
		if a == "recon" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("recon appears %d times in %v", count, agents)
	}
}

func TestSeedPhaseAgentSkillsIdempotent(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := s.seedPhaseAgentSkills(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	var first int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon'`).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if first == 0 {
		t.Fatal("no skills seeded for recon")
	}
	if err := s.seedPhaseAgentSkills(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	var second int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon'`).Scan(&second); err != nil {
		t.Fatal(err)
	}
	if second != first {
		t.Fatalf("skill rows changed: %d -> %d", first, second)
	}
	var visible int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon' AND v.skill_name='recon-and-methodology'`).Scan(&visible); err != nil {
		t.Fatal(err)
	}
	if visible != 1 {
		t.Fatal("recon-and-methodology not visible to recon")
	}
	for _, skill := range []string{"phase-recon-kb", "scopesentry", "ctf-web"} {
		var n int
		if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon' AND v.skill_name=?1`, skill).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("%s not visible to recon", skill)
		}
	}
}

func TestSeedCleanupSkillOnlyIfMissing(t *testing.T) {
	s, d, dir := newPhaseSeedServer(t)
	if err := s.seedCleanupSkill(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	path := filepath.Join(dir, "pentest-cleanup", "SKILL.md")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("cleanup skill not written: %v", err)
	}
	if !strings.Contains(string(data), "name: pentest-cleanup") {
		t.Fatalf("unexpected skill content: %s", data)
	}
	const custom = "---\nname: pentest-cleanup\ndescription: custom\n---\nkeep me"
	if err := os.WriteFile(path, []byte(custom), 0o644); err != nil {
		t.Fatal(err)
	}
	// Reset the one-shot flag so the seed runs again; existing content must survive.
	if err := d.SetSetting("phase_agents_cleanup_skill_v1", "false"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedCleanupSkill(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != custom {
		t.Fatalf("existing skill was overwritten:\n%s", data)
	}
}

func TestSeedPhaseAgentMCPGroups(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	mainID, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	recon, err := d.GetAgentByKey("recon")
	if err != nil || recon == nil {
		t.Fatalf("recon agent: %v", err)
	}
	// Simulate the old shared-server + per-tool visibility.
	if err := d.ToggleVisibility(recon.ID, "mcp", mainID, true); err != nil {
		t.Fatal(err)
	}
	if err := d.AddAgentMCPToolVisibility(recon.ID, mainID, "pentest_dir_enum"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatalf("seed groups: %v", err)
	}
	rows, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	var group *db.MCPServer
	groups := 0
	for _, m := range rows {
		if len(m.Name) > len(pentestToolsMCPName) && m.Name[:len(pentestToolsMCPName)] == pentestToolsMCPName {
			if m.Name == pentestToolsMCPName+" · 信息收集" {
				group = m
			}
			if m.ID != mainID {
				groups++
			}
		}
	}
	if group == nil || len(group.ToolFilter) == 0 {
		t.Fatalf("recon group not created: %+v", group)
	}
	if groups != 6 {
		t.Fatalf("phase groups = %d, want 6", groups)
	}
	visible, err := d.AgentVisible(recon.ID, "mcp")
	if err != nil || len(visible) != 1 || visible[0] != group.ID {
		t.Fatalf("recon visibility = %v/%v, want group %d", visible, err, group.ID)
	}
	if _, has, err := d.AgentVisibleMCPTools(recon.ID, mainID); err != nil || has {
		t.Fatalf("old main-server tool rows survived: has=%v err=%v", has, err)
	}
}

func TestSeedPhaseAgentMCPGroupsSyncsEndpoint(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	mainID, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://old", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatal(err)
	}
	// Simulate the sidecar restarting on a new port.
	var main *db.MCPServer
	rows, _ := d.ListMCP()
	for _, m := range rows {
		if m.ID == mainID {
			main = m
		}
	}
	main.URL = "http://new"
	if _, err := d.SaveMCP(main); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatal(err)
	}
	rows, _ = d.ListMCP()
	for _, m := range rows {
		if m.Name == pentestToolsMCPName+" · 信息收集" {
			if m.URL != "http://new" {
				t.Fatalf("group URL = %q, want http://new", m.URL)
			}
			if len(m.ToolFilter) == 0 {
				t.Fatal("group tool filter lost during endpoint sync")
			}
			return
		}
	}
	t.Fatal("recon group missing")
}

func TestSeedPhaseKnowledgeBasesOnlyIfMissing(t *testing.T) {
	s, d, dir := newPhaseSeedServer(t)
	if err := s.seedPhaseKnowledgeBases(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	path := filepath.Join(dir, "phase-recon-kb", "SKILL.md")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("recon KB not written: %v", err)
	}
	text := string(data)
	for _, want := range []string{"name: phase-recon-kb", "recon-and-methodology", "ctf-web"} {
		if !strings.Contains(text, want) {
			t.Fatalf("KB missing %q:\n%s", want, text)
		}
	}
	reg, err := skill.LoadDir(dir)
	if err != nil {
		t.Fatalf("generated KB is not loadable: %v", err)
	}
	if _, ok := reg.Get("phase-recon-kb"); !ok {
		t.Fatal("phase-recon-kb not found by skill.LoadDir")
	}
	const custom = "---\nname: phase-recon-kb\ndescription: custom\n---\nkeep me"
	if err := os.WriteFile(path, []byte(custom), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := d.SetSetting("phase_agents_skill_kb_v1", "false"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseKnowledgeBases(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != custom {
		t.Fatalf("existing KB was overwritten:\n%s", data)
	}
}

func TestPhaseSkillCatalogCoversBundledSkills(t *testing.T) {
	root := filepath.Join("..", "desktop", "skills")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read bundled skills: %v", err)
	}
	covered := map[string]bool{}
	for _, names := range agent.PhaseSkillCatalog {
		for _, name := range names {
			covered[name] = true
		}
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if !covered[e.Name()] {
			t.Errorf("bundled skill %q is not classified into any phase", e.Name())
		}
	}
	for phase, names := range agent.PhaseSkillCatalog {
		for _, name := range names {
			if agent.PhaseKBName(phase) == name && name != "" {
				continue // generated at startup, not in the bundled tree
			}
			if _, err := os.Stat(filepath.Join(root, name)); err != nil {
				t.Errorf("%s catalog references missing skill %q", phase, name)
			}
		}
	}
}

func TestEnsurePhaseMCPGroupParamDiscover(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if _, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://127.0.0.1:1", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	reconID, err := d.SaveMCP(&db.MCPServer{
		Name: pentestToolsMCPName + " · 信息收集", Transport: "http", URL: "http://127.0.0.1:1",
		Enabled: true, ToolFilter: []string{"pentest_dir_enum"},
	})
	if err != nil {
		t.Fatal(err)
	}
	// An empty filter means "user has not narrowed this group"; the migration
	// must not inject tools into it.
	vulnID, err := d.SaveMCP(&db.MCPServer{
		Name: pentestToolsMCPName + " · 漏洞测试", Transport: "http", URL: "http://127.0.0.1:1",
		Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.SetSetting("phase_agents_mcp_groups_v1", "true"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatal(err)
	}
	rows, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range rows {
		switch m.ID {
		case reconID:
			if !containsString(m.ToolFilter, "pentest_param_discover") {
				t.Fatalf("param_discover not added to recon: %#v", m.ToolFilter)
			}
			if !containsString(m.ToolFilter, "pentest_dir_enum") {
				t.Fatalf("existing recon filter lost: %#v", m.ToolFilter)
			}
		case vulnID:
			if len(m.ToolFilter) != 0 {
				t.Fatalf("empty filter must stay empty: %#v", m.ToolFilter)
			}
		}
	}
	if v, _, _ := d.GetSetting("phase_agents_mcp_groups_param_discover_v1"); v != "true" {
		t.Fatalf("migration flag = %q", v)
	}
}

func TestEnsurePhaseMCPGroupFTPBrute(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if _, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://127.0.0.1:1", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	groupID, err := d.SaveMCP(&db.MCPServer{
		Name: pentestToolsMCPName + " · 漏洞测试", Transport: "http", URL: "http://127.0.0.1:1",
		Enabled: true, ToolFilter: []string{"pentest_sqlmap"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.SetSetting("phase_agents_mcp_groups_v1", "true"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatal(err)
	}
	rows, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range rows {
		if m.ID != groupID {
			continue
		}
		if !containsString(m.ToolFilter, "pentest_ftp_brute") {
			t.Fatalf("ftp brute not added: %#v", m.ToolFilter)
		}
		if !containsString(m.ToolFilter, "pentest_sqlmap") {
			t.Fatalf("existing filter lost: %#v", m.ToolFilter)
		}
	}
	if v, _, _ := d.GetSetting("phase_agents_mcp_groups_ftp_brute_v1"); v != "true" {
		t.Fatalf("migration flag = %q", v)
	}
}

func TestEnsurePhaseMCPGroupFTPBruteKeepsEmptyFilter(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if _, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://127.0.0.1:1", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	groupID, err := d.SaveMCP(&db.MCPServer{
		Name: pentestToolsMCPName + " · 漏洞测试", Transport: "http", URL: "http://127.0.0.1:1",
		Enabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.ensurePhaseMCPGroupFTPBrute(); err != nil {
		t.Fatal(err)
	}
	rows, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range rows {
		if m.ID == groupID && len(m.ToolFilter) != 0 {
			t.Fatalf("empty filter must stay empty: %#v", m.ToolFilter)
		}
	}
}

func TestEnsurePhaseMCPGroupListener(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if _, err := d.SaveMCP(&db.MCPServer{Name: pentestToolsMCPName, Transport: "http", URL: "http://127.0.0.1:1", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	groupID, err := d.SaveMCP(&db.MCPServer{
		Name: pentestToolsMCPName + " · 漏洞利用", Transport: "http", URL: "http://127.0.0.1:1",
		Enabled: true, ToolFilter: []string{"pentest_jndi"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.SetSetting("phase_agents_mcp_groups_v1", "true"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentMCPGroups(); err != nil {
		t.Fatal(err)
	}
	rows, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, m := range rows {
		if m.ID == groupID {
			found = true
			has := false
			for _, tool := range m.ToolFilter {
				if tool == "pentest_listener" {
					has = true
				}
			}
			if !has {
				t.Fatalf("listener not added: %#v", m.ToolFilter)
			}
		}
	}
	if !found {
		t.Fatal("exploit group missing")
	}
	if v, _, _ := d.GetSetting("phase_agents_mcp_groups_listener_v1"); v != "true" {
		t.Fatalf("migration flag = %q", v)
	}
}

func TestSeedPhaseAgentIntelTools(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	tools := []string{"record_asset_intel", "list_asset_intel"}
	for _, key := range tools {
		if err := d.SeedTool(key, "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.seedPhaseAgentIntelTools(); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentIntelTools(); err != nil { // 幂等
		t.Fatal(err)
	}
	phases := []string{"recon", "vuln_test", "exploit"}
	for _, key := range tools {
		var raw []byte
		if err := d.QueryRow(`SELECT agents FROM tools WHERE key=?1`, key).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var agents []string
		if err := json.Unmarshal(raw, &agents); err != nil {
			t.Fatal(err)
		}
		for _, phase := range phases {
			count := 0
			for _, a := range agents {
				if a == phase {
					count++
				}
			}
			if count != 1 {
				t.Fatalf("%s bound to %s %d times: %v", key, phase, count, agents)
			}
		}
	}
	if v, _, _ := d.GetSetting("phase_agents_intel_tools_v1"); v != "true" {
		t.Fatalf("migration flag = %q", v)
	}
}

func TestSeedPhaseAgentCompanyTool(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := d.SeedTool("list_companies", "", json.RawMessage(`{}`), json.RawMessage(`["mainagent"]`)); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentCompanyTool(); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentCompanyTool(); err != nil {
		t.Fatal(err)
	}
	var raw []byte
	if err := d.QueryRow(`SELECT agents FROM tools WHERE key='list_companies'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var agents []string
	if err := json.Unmarshal(raw, &agents); err != nil {
		t.Fatal(err)
	}
	for _, phase := range []string{"recon", "vuln_test", "exploit", "privesc", "lateral"} {
		count := 0
		for _, a := range agents {
			if a == phase {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("list_companies bound to %s %d times: %v", phase, count, agents)
		}
	}
	if v, _, _ := d.GetSetting("phase_agents_company_tool_v1"); v != "true" {
		t.Fatalf("migration flag = %q", v)
	}
}

func TestRefreshBuiltinToolSpecsPreservesUserEdits(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := d.SeedTool("list_assets",
		"查询资产库：DSL 表达式搜索，旧描述 port/status_code/company_id(整数)。",
		json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := d.SeedTool("list_companies",
		"旧描述。可选 search 按公司名模糊过滤(不区分大小写)，留空返回全部。",
		json.RawMessage(`{}`), json.RawMessage(`["mainagent"]`)); err != nil {
		t.Fatal(err)
	}
	if err := d.SeedTool("record_asset_intel", "用户自定义描述", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := s.refreshBuiltinToolSpecs(); err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]string{
		"list_assets":    "company/company_name",
		"list_companies": "visible=false",
	} {
		var desc string
		if err := d.QueryRow(`SELECT description FROM tools WHERE key=?1`, key).Scan(&desc); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(desc, want) {
			t.Fatalf("%s description not refreshed: %q", key, desc)
		}
	}
	var custom string
	if err := d.QueryRow(`SELECT description FROM tools WHERE key='record_asset_intel'`).Scan(&custom); err != nil {
		t.Fatal(err)
	}
	if custom != "用户自定义描述" {
		t.Fatalf("user-edited description overwritten: %q", custom)
	}
}
