package db

import "testing"

func TestMCPServerToolFilterRoundTrip(t *testing.T) {
	d := openNetworkTestDB(t)
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM pragma_table_info('mcp_servers') WHERE name='tool_filter'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatal("mcp_servers.tool_filter missing")
	}
	id, err := d.SaveMCP(&MCPServer{
		Name: "group", Transport: "http", URL: "http://127.0.0.1:1", Enabled: true,
		ToolFilter: []string{"t1", "t2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	servers, err := d.ListMCP()
	if err != nil {
		t.Fatal(err)
	}
	var got *MCPServer
	for _, s := range servers {
		if s.ID == id {
			got = s
		}
	}
	if got == nil || len(got.ToolFilter) != 2 || got.ToolFilter[0] != "t1" || got.ToolFilter[1] != "t2" {
		t.Fatalf("tool filter = %+v", got)
	}
	got.ToolFilter = []string{"t3"}
	if _, err := d.SaveMCP(got); err != nil {
		t.Fatal(err)
	}
	servers, _ = d.ListMCP()
	for _, s := range servers {
		if s.ID == id {
			if len(s.ToolFilter) != 1 || s.ToolFilter[0] != "t3" {
				t.Fatalf("updated filter = %+v", s.ToolFilter)
			}
			return
		}
	}
	t.Fatal("server not found after update")
}
