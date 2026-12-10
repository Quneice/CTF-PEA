package agent

import (
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func TestTaskContextNote(t *testing.T) {
	got := taskContextNote(12)
	for _, want := range []string{"任务上下文", "#12", "record_fact", "insert_assets"} {
		if !strings.Contains(got, want) {
			t.Fatalf("note missing %q: %s", want, got)
		}
	}
	if hasTaskContextTools(nil) {
		t.Fatal("empty tools must not advertise task context")
	}
	tools := []actool.CoreTool{NewToolSet(nil, "").recordFact()}
	if !hasTaskContextTools(tools) {
		t.Fatal("record_fact should mark task context available")
	}
}
