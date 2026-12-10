package agent

import (
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func namedTool(name string) actool.CoreTool {
	return actool.Build(actool.Spec{Name: name, Schema: map[string]any{"type": "object"}})
}

func TestNdayGuidanceOnlyWhenToolPresent(t *testing.T) {
	if got := ndayGuidanceFor([]actool.CoreTool{namedTool("Read"), namedTool("Bash")}); got != "" {
		t.Fatalf("unexpected guidance without nday tools: %q", got)
	}
	got := ndayGuidanceFor([]actool.CoreTool{namedTool("nday_search"), namedTool("Bash")})
	if !strings.Contains(got, "Nday 案例库") {
		t.Fatalf("guidance = %q", got)
	}
	system, _ := deferredSystem("base", DeferredInfo{NdayGuidance: got})
	if !strings.Contains(strings.Join(system, "\n"), "Nday 案例库") {
		t.Fatal("deferredSystem did not append nday guidance")
	}
}
