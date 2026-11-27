package server

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func ndayToolByName(tools []actool.CoreTool, name string) actool.CoreTool {
	for _, tool := range tools {
		if tool.Name() == name {
			return tool
		}
	}
	return nil
}

func TestNdayHostToolsSearchAndGet(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	defer m.Close()
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	defer s.Close()
	defer cancel()

	root := t.TempDir()
	writeNdayFixture(t, root)
	if st := s.ensureNday(); st == nil {
		t.Fatal("nday store unavailable")
	} else if err := st.Sync(context.Background(), root, nil); err != nil {
		t.Fatal(err)
	}
	tools := s.ndayHostTools()
	searchTool := ndayToolByName(tools, "nday_search")
	if searchTool == nil {
		t.Fatal("nday_search not present")
	}
	res, err := searchTool.Call(context.Background(), json.RawMessage(`{"q":"Confluence"}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError || !strings.Contains(res.Flatten(), "Confluence - Remote Code Execution") {
		t.Fatalf("search result = %s", res.Flatten())
	}
	var found struct {
		Items []struct {
			ID int64 `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(res.Flatten()), &found); err != nil || len(found.Items) != 1 {
		t.Fatalf("search json = %s (%v)", res.Flatten(), err)
	}
	getTool := ndayToolByName(tools, "nday_get_doc")
	docRes, err := getTool.Call(context.Background(), json.RawMessage(`{"id":`+strconv.FormatInt(found.Items[0].ID, 10)+`}`), nil)
	if err != nil || docRes.IsError {
		t.Fatalf("get doc = %s (%v)", docRes.Flatten(), err)
	}
	if !strings.Contains(docRes.Flatten(), "Remote Code Execution") {
		t.Fatalf("get doc body missing: %s", docRes.Flatten())
	}
	truncated, err := getTool.Call(context.Background(), json.RawMessage(`{"id":`+strconv.FormatInt(found.Items[0].ID, 10)+`,"max_chars":10}`), nil)
	if err != nil || !strings.Contains(truncated.Flatten(), `"truncated":true`) {
		t.Fatalf("truncation not reported: %s (%v)", truncated.Flatten(), err)
	}
}

func TestNdayToolsSeededAndBound(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	defer m.Close()
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	defer s.Close()
	defer cancel()

	for _, key := range []string{"nday_search", "nday_get_doc"} {
		tool, err := m.pg.GetTool(key)
		if err != nil || tool == nil {
			t.Fatalf("tool %s not seeded: %v", key, err)
		}
		for _, agent := range []string{"worker", "planner", "pentest", "auto"} {
			found := false
			for _, a := range tool.Agents {
				if a == agent {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("tool %s not bound to %s: %v", key, agent, tool.Agents)
			}
		}
	}
}
