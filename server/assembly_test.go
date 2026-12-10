package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

// hasSkillTool reports whether the packed tool set contains the Skill meta-tool.
func hasSkillTool(tools []actool.CoreTool) bool {
	for _, t := range tools {
		if t.Name() == "Skill" {
			return true
		}
	}
	return false
}

// TestAssembleVisibleSkill verifies a filesystem skill made visible to an agent is
// packed into that agent's tool set (as the single Skill meta-tool) via the wired
// ToolAugment hook. Skills live on disk under skillDir; visibility is a per-agent
// (agent × skill_name) row keyed by the skill's directory name.
func TestAssembleVisibleSkill(t *testing.T) {
	dsn, _, err := db.DSN()
	if err != nil {
		t.Skipf("no database config (%v) — skipping", err)
	}
	pg, err := db.Open(dsn)
	if err != nil {
		t.Skipf("postgres unavailable (%v) — skipping", err)
	}
	defer pg.Close()

	// Filesystem skill fixture: <skillDir>/t-assemble/SKILL.md. The directory name
	// (t-assemble) is the visibility key matched against AgentSkillNames.
	skillDir := t.TempDir()
	const skillName = "t-assemble"
	if err := os.MkdirAll(filepath.Join(skillDir, skillName), 0o755); err != nil {
		t.Fatal(err)
	}
	md := "---\nname: t-assemble\ndescription: do the thing\n---\ndo the thing"
	if err := os.WriteFile(filepath.Join(skillDir, skillName, "SKILL.md"), []byte(md), 0o644); err != nil {
		t.Fatal(err)
	}

	wireAgentAugment(pg, skillDir, nil)
	t.Cleanup(func() { agent.ToolAugment = nil })

	ag, _ := pg.GetAgentByKey("planner")
	if ag == nil {
		t.Fatal("planner agent missing")
	}

	// Isolate this test from whatever skill visibility the planner already has in the
	// shared DB: clear it now, restore it on cleanup.
	orig, _ := pg.AgentSkillNames(ag.ID)
	if err := pg.SetAgentSkillVisibility(ag.ID, nil); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pg.SetAgentSkillVisibility(ag.ID, orig) })

	// before: skill not visible → no Skill meta-tool
	extra, _, cleanup := agent.ToolAugment(context.Background(), "planner")
	cleanup()
	if hasSkillTool(extra) {
		t.Fatalf("expected no Skill meta-tool before the skill is made visible")
	}

	// make the skill visible to planner
	if err := pg.ToggleSkillVisibility(ag.ID, skillName, true); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pg.ToggleSkillVisibility(ag.ID, skillName, false) })

	// after: the Skill meta-tool is packed in
	extra, _, cleanup = agent.ToolAugment(context.Background(), "planner")
	defer cleanup()
	if !hasSkillTool(extra) {
		t.Fatalf("expected the Skill meta-tool after making the skill visible")
	}

	// AugmentTools appends extra to base without filtering base
	combined, _, c2 := agent.AugmentTools(context.Background(), "planner", nil)
	defer c2()
	if !hasSkillTool(combined) {
		t.Fatalf("AugmentTools should surface the Skill meta-tool")
	}
}

// fakeMCPToolsServer is a minimal Streamable HTTP MCP endpoint exposing the
// given tool names. It answers initialize / notifications/initialized /
// tools/list, which is all wireAgentAugment needs.
func fakeMCPToolsServer(t *testing.T, tools []string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		switch req.Method {
		case "initialize":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{
					"protocolVersion": "2025-06-18",
					"capabilities":    map[string]any{},
					"serverInfo":      map[string]any{"name": "fake-mcp", "version": "1"},
				},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			list := make([]map[string]any, 0, len(tools))
			for _, name := range tools {
				list = append(list, map[string]any{
					"name": name, "description": "fake " + name,
					"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
				})
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0", "id": req.ID,
				"result": map[string]any{"tools": list},
			})
		default:
			http.Error(w, "unknown method", http.StatusBadRequest)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func testMCPToolNames(tools []actool.CoreTool) map[string]bool {
	out := map[string]bool{}
	for _, t := range tools {
		out[t.Name()] = true
	}
	return out
}

func TestAugmentToolsMCPToolFilter(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "mcp-filter.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	pg, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer pg.Close()
	srv := fakeMCPToolsServer(t, []string{"t1", "t2", "t3"})
	serverID, err := pg.SaveMCP(&db.MCPServer{Name: "fake-mcp", Transport: "http", URL: srv.URL, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	a, err := pg.GetAgentByKey("recon")
	if err != nil || a == nil {
		t.Fatalf("recon agent: %v", err)
	}
	if err := pg.ToggleVisibility(a.ID, "mcp", serverID, true); err != nil {
		t.Fatal(err)
	}
	if err := pg.SetAgentMCPToolVisibility(a.ID, serverID, []string{"t1"}); err != nil {
		t.Fatal(err)
	}
	wireAgentAugment(pg, t.TempDir(), nil)
	t.Cleanup(func() { agent.ToolAugment = nil })

	extra, _, cleanup := agent.ToolAugment(context.Background(), "recon")
	defer cleanup()
	names := testMCPToolNames(extra)
	if !names["mcp__fake-mcp__t1"] {
		t.Fatalf("t1 missing: %v", names)
	}
	if names["mcp__fake-mcp__t2"] || names["mcp__fake-mcp__t3"] {
		t.Fatalf("unlisted tools exposed: %v", names)
	}

	// Clearing tool rows keeps the server-level row: all tools are visible again.
	if err := pg.SetAgentMCPToolVisibility(a.ID, serverID, nil); err != nil {
		t.Fatal(err)
	}
	extra, _, cleanup2 := agent.ToolAugment(context.Background(), "recon")
	defer cleanup2()
	names = testMCPToolNames(extra)
	for _, want := range []string{"mcp__fake-mcp__t1", "mcp__fake-mcp__t2", "mcp__fake-mcp__t3"} {
		if !names[want] {
			t.Fatalf("%s missing after clearing tool rows: %v", want, names)
		}
	}
}

func TestAugmentToolsMCPToolFilterByServerConfig(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "mcp-server-filter.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	pg, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer pg.Close()
	srv := fakeMCPToolsServer(t, []string{"t1", "t2", "t3"})
	serverID, err := pg.SaveMCP(&db.MCPServer{
		Name: "fake-group", Transport: "http", URL: srv.URL, Enabled: true,
		ToolFilter: []string{"t1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	a, err := pg.GetAgentByKey("recon")
	if err != nil || a == nil {
		t.Fatalf("recon agent: %v", err)
	}
	if err := pg.ToggleVisibility(a.ID, "mcp", serverID, true); err != nil {
		t.Fatal(err)
	}
	wireAgentAugment(pg, t.TempDir(), nil)
	t.Cleanup(func() { agent.ToolAugment = nil })
	extra, _, cleanup := agent.ToolAugment(context.Background(), "recon")
	defer cleanup()
	names := testMCPToolNames(extra)
	if !names["mcp__fake-group__t1"] {
		t.Fatalf("t1 missing: %v", names)
	}
	if names["mcp__fake-group__t2"] || names["mcp__fake-group__t3"] {
		t.Fatalf("server tool_filter leaked: %v", names)
	}
}

func TestDiscoverMCPCachesFilteredTools(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "mcp-cache-filter.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	pg, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer pg.Close()
	srv := fakeMCPToolsServer(t, []string{"t1", "t2", "t3"})
	m := &db.MCPServer{Name: "fake-cache", Transport: "http", URL: srv.URL, Enabled: true, ToolFilter: []string{"t2"}}
	id, err := pg.SaveMCP(m)
	if err != nil {
		t.Fatal(err)
	}
	m.ID = id
	s := &Server{m: &Manager{pg: pg}}
	if err := s.discoverAndCacheMCP(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	names, err := pg.MCPToolNames(id)
	if err != nil {
		t.Fatal(err)
	}
	if len(names) != 1 || names[0] != "t2" {
		t.Fatalf("cached tools = %v", names)
	}
}

// TestToolAugmentEmitsPhaseSkillGuidance verifies the phase worker's system
// prompt gets a knowledge-base block naming the actual visible skills and the
// generated phase KB entry skill.
func TestToolAugmentEmitsPhaseSkillGuidance(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "phase-skill-guidance.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	pg, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer pg.Close()
	skillDir := t.TempDir()
	for _, name := range []string{"phase-recon-kb", "recon-and-methodology"} {
		dir := filepath.Join(skillDir, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		md := "---\nname: " + name + "\ndescription: test skill\n---\nbody"
		if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(md), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	a, err := pg.GetAgentByKey("recon")
	if err != nil || a == nil {
		t.Fatalf("recon agent: %v", err)
	}
	for _, name := range []string{"phase-recon-kb", "recon-and-methodology"} {
		if err := pg.ToggleSkillVisibility(a.ID, name, true); err != nil {
			t.Fatal(err)
		}
	}
	wireAgentAugment(pg, skillDir, nil)
	t.Cleanup(func() { agent.ToolAugment = nil })

	_, def, cleanup := agent.ToolAugment(context.Background(), "recon")
	defer cleanup()
	for _, want := range []string{
		`<phase-knowledge-base phase="recon">`,
		`Skill("phase-recon-kb")`,
		"recon-and-methodology",
	} {
		if !strings.Contains(def.SkillGuidance, want) {
			t.Fatalf("SkillGuidance missing %q:\n%s", want, def.SkillGuidance)
		}
	}
}
