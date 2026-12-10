package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func newAgentVisibilityTestServer(t *testing.T) (*Server, *db.DB, *db.Agent, int64, int64) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "agent-vis.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	a, err := d.GetAgentByKey("recon")
	if err != nil || a == nil {
		t.Fatalf("recon agent: %v", err)
	}
	s1, err := d.SaveMCP(&db.MCPServer{Name: "s1", Transport: "http", URL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := d.SaveMCP(&db.MCPServer{Name: "s2", Transport: "http", URL: "http://127.0.0.1:2", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.ToggleVisibility(a.ID, "mcp", s1, true); err != nil {
		t.Fatal(err)
	}
	if err := d.ToggleVisibility(a.ID, "mcp", s2, true); err != nil {
		t.Fatal(err)
	}
	return &Server{m: &Manager{pg: d}}, d, a, s1, s2
}

func agentReq(method, body, key string) *http.Request {
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, "/api/agents/"+key, nil)
	} else {
		r = httptest.NewRequest(method, "/api/agents/"+key, strings.NewReader(body))
	}
	r.SetPathValue("key", key)
	return r
}

func TestAgentVisibilityMCPTools(t *testing.T) {
	s, d, a, s1, s2 := newAgentVisibilityTestServer(t)
	if err := d.SetAgentMCPToolVisibility(a.ID, s1, []string{"t1"}); err != nil {
		t.Fatal(err)
	}
	if err := d.SetAgentMCPToolVisibility(a.ID, s2, []string{"old"}); err != nil {
		t.Fatal(err)
	}

	// GET: tool-level list is returned per server id.
	rec := httptest.NewRecorder()
	s.pgGetAgent(rec, agentReq(http.MethodGet, "", "recon"))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET status = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Visibility struct {
			MCP      []int64             `json:"mcp"`
			MCPTools map[string][]string `json:"mcp_tools"`
		} `json:"visibility"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if names := got.Visibility.MCPTools[strconv.FormatInt(s1, 10)]; len(names) != 1 || names[0] != "t1" {
		t.Fatalf("GET s1 tools = %v", got.Visibility.MCPTools)
	}

	// PUT: only servers present in mcp_tools are updated; s2 keeps its old row.
	body := fmt.Sprintf(`{"mcp":[%d,%d],"skill":[],"mcp_tools":{"%d":["t1","t2"]}}`, s1, s2, s1)
	rec = httptest.NewRecorder()
	s.pgSetAgentVisibility(rec, agentReq(http.MethodPut, body, "recon"))
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT status = %d %s", rec.Code, rec.Body.String())
	}
	names, has, err := d.AgentVisibleMCPTools(a.ID, s1)
	if err != nil || !has || len(names) != 2 {
		t.Fatalf("s1 tools after PUT = %v/%v/%v", names, has, err)
	}
	names, has, err = d.AgentVisibleMCPTools(a.ID, s2)
	if err != nil || !has || len(names) != 1 || names[0] != "old" {
		t.Fatalf("s2 tools after PUT = %v/%v/%v", names, has, err)
	}
}
