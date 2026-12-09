package db

import "testing"

func TestAgentVisibleMCPTools(t *testing.T) {
	d := openNetworkTestDB(t)
	a, err := d.GetAgentByKey("recon")
	if err != nil || a == nil {
		t.Fatalf("recon agent: %v %+v", err, a)
	}
	serverID, err := d.SaveMCP(&MCPServer{Name: "fake", Transport: "http", URL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	names, has, err := d.AgentVisibleMCPTools(a.ID, serverID)
	if err != nil {
		t.Fatal(err)
	}
	if has || len(names) != 0 {
		t.Fatalf("empty visibility = %v/%v", names, has)
	}
	// Server-level visibility (empty mcp_tool_name) is not a tool-level row.
	if err := d.ToggleVisibility(a.ID, "mcp", serverID, true); err != nil {
		t.Fatal(err)
	}
	names, has, err = d.AgentVisibleMCPTools(a.ID, serverID)
	if err != nil {
		t.Fatal(err)
	}
	if has || len(names) != 0 {
		t.Fatalf("server-level row leaked into tools = %v/%v", names, has)
	}
	if err := d.SetAgentMCPToolVisibility(a.ID, serverID, []string{"t1", "t2"}); err != nil {
		t.Fatal(err)
	}
	names, has, err = d.AgentVisibleMCPTools(a.ID, serverID)
	if err != nil {
		t.Fatal(err)
	}
	if !has || len(names) != 2 || names[0] != "t1" || names[1] != "t2" {
		t.Fatalf("tool visibility = %v/%v", names, has)
	}
	if err := d.SetAgentMCPToolVisibility(a.ID, serverID, []string{"t3"}); err != nil {
		t.Fatal(err)
	}
	names, has, err = d.AgentVisibleMCPTools(a.ID, serverID)
	if err != nil {
		t.Fatal(err)
	}
	if !has || len(names) != 1 || names[0] != "t3" {
		t.Fatalf("replaced visibility = %v/%v", names, has)
	}
	if err := d.AddAgentMCPToolVisibility(a.ID, serverID, "t1"); err != nil {
		t.Fatal(err)
	}
	if err := d.AddAgentMCPToolVisibility(a.ID, serverID, "t1"); err != nil {
		t.Fatal(err)
	}
	names, _, err = d.AgentVisibleMCPTools(a.ID, serverID)
	if err != nil {
		t.Fatal(err)
	}
	if len(names) != 2 {
		t.Fatalf("add-only rows = %v", names)
	}
}
