package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Autumn-27/norma/llm"
	actool "github.com/Autumn-27/norma/tool"
)

func TestDeferredSystem_NoGlobal(t *testing.T) {
	// No global MCP names → single-segment system, but the cache boundary is
	// still set so the (session-fixed) system+tools prefix is prompt-cached.
	// boundary=0 left every turn's 8-15K token static prefix fully uncached.
	sys, boundary := deferredSystem("SYS", DeferredInfo{})
	if len(sys) != 1 || sys[0] != "SYS" {
		t.Fatalf("expected [SYS] — got %v", sys)
	}
	if boundary != len(sys) {
		t.Fatalf("boundary=%d want %d (whole prompt cached even without deferred block)", boundary, len(sys))
	}
}

func TestDeferredSystem_WithGlobal(t *testing.T) {
	def := DeferredInfo{
		Deferred:    []string{"mcp__browser__navigate", "mcp__browser__click"},
		GlobalNames: []string{"mcp__browser__navigate", "mcp__browser__click"},
	}
	sys, boundary := deferredSystem("SYS", def)
	if len(sys) != 2 || sys[0] != "SYS" {
		t.Fatalf("expected [SYS, block], got %v", sys)
	}
	if !strings.Contains(sys[1], "<available-deferred-tools>") ||
		!strings.Contains(sys[1], "mcp__browser__navigate") {
		t.Fatalf("block missing names:\n%s", sys[1])
	}
	if boundary != len(sys) {
		t.Fatalf("boundary=%d want %d (whole prompt cached)", boundary, len(sys))
	}
}

func TestDeferredSystem_GatedNotInBlock(t *testing.T) {
	// A skill-gated server's tools are deferred but NOT in the global block.
	def := DeferredInfo{
		Deferred:    []string{"mcp__browser__navigate", "mcp__secret__do"},
		GlobalNames: []string{"mcp__browser__navigate"}, // secret gated → excluded
	}
	sys, _ := deferredSystem("SYS", def)
	if strings.Contains(sys[1], "mcp__secret__do") {
		t.Fatalf("gated tool must not appear in global block:\n%s", sys[1])
	}
	if !strings.Contains(sys[1], "mcp__browser__navigate") {
		t.Fatal("global tool should appear in block")
	}
}

func TestSeedUnlockFromHistory(t *testing.T) {
	skillCall := func(name string) llm.ContentBlock {
		return llm.ContentBlock{Type: llm.BlockToolUse, Name: "Skill", Input: json.RawMessage(`{"name":"` + name + `"}`)}
	}
	msgs := []llm.Message{
		{Role: llm.RoleAssistant, Content: []llm.ContentBlock{skillCall("browsing")}},
		{Role: llm.RoleAssistant, Content: []llm.ContentBlock{
			{Type: llm.BlockToolUse, Name: "Bash", Input: json.RawMessage(`{}`)}, // ignored
			skillCall("recon"),
		}},
	}
	var got []string
	seedUnlockFromHistory(msgs, func(name string) { got = append(got, name) })
	if strings.Join(got, ",") != "browsing,recon" {
		t.Fatalf("unlocked=%v want [browsing recon]", got)
	}
	seedUnlockFromHistory(msgs, nil) // nil → no-op, no panic
}

// TestUnlockGatingFlow mirrors what OnInvoke / seedUnlockFromHistory do: a gated
// tool starts locked and becomes callable only after its skill unlocks it.
func TestUnlockGatingFlow(t *testing.T) {
	serverTools := map[string][]string{"secret": {"mcp__secret__do"}}
	unlock := actool.NewUnlockSet("mcp__browser__navigate") // global only
	unlockSkill := func(name string) {
		if name == "unlock-secret" {
			unlock.Add(serverTools["secret"]...)
		}
	}
	if unlock.Has("mcp__secret__do") {
		t.Fatal("gated tool should start locked")
	}
	unlockSkill("unlock-secret")
	if !unlock.Has("mcp__secret__do") {
		t.Fatal("gated tool should be unlocked after skill load")
	}
}

func TestDeferredSystem_PentestToolPolicy(t *testing.T) {
	def := DeferredInfo{
		Deferred: []string{
			"mcp__Pentest Tools__pentest_dir_enum",
			"mcp__Pentest Tools__pentest_get_job",
		},
		GlobalNames: []string{
			"mcp__Pentest Tools__pentest_dir_enum",
			"mcp__Pentest Tools__pentest_get_job",
		},
	}
	sys, boundary := deferredSystem("SYS", def)
	if len(sys) != 3 {
		t.Fatalf("expected [SYS, deferred block, pentest policy], got %d segments: %v", len(sys), sys)
	}
	if !strings.Contains(sys[1], "<available-deferred-tools>") {
		t.Fatalf("deferred block missing:\n%s", sys[1])
	}
	policy := sys[2]
	for _, want := range []string{
		"<pentest-tools-policy>", "CTF", "目录枚举", "不是必做步骤",
		"独立复现", "SearchExtraTools", "ExecuteExtraTool", "Bash/curl/Python",
		"Skill(solve-challenge)", "Skill(ctf-web)",
	} {
		if !strings.Contains(policy, want) {
			t.Fatalf("pentest policy missing %q:\n%s", want, policy)
		}
	}
	if boundary != len(sys) {
		t.Fatalf("boundary=%d want %d", boundary, len(sys))
	}
}

func TestDeferredSystem_NoPentestPolicyWithoutPentestTools(t *testing.T) {
	def := DeferredInfo{
		Deferred:    []string{"mcp__browser__navigate"},
		GlobalNames: []string{"mcp__browser__navigate"},
	}
	sys, _ := deferredSystem("SYS", def)
	for _, segment := range sys {
		if strings.Contains(segment, "<pentest-tools-policy>") {
			t.Fatalf("pentest policy must not appear without pentest tools:\n%s", segment)
		}
	}
}

func TestDeferredSystem_NoPentestPolicyForGatedTools(t *testing.T) {
	// Skill-gated pentest tools are deferred but not globally visible yet.
	def := DeferredInfo{
		Deferred:    []string{"mcp__Pentest Tools__pentest_dir_enum", "mcp__browser__navigate"},
		GlobalNames: []string{"mcp__browser__navigate"},
	}
	sys, _ := deferredSystem("SYS", def)
	for _, segment := range sys {
		if strings.Contains(segment, "<pentest-tools-policy>") {
			t.Fatalf("gated pentest tools must not trigger the policy:\n%s", segment)
		}
	}
}

func TestBuiltinPentestPromptsMentionDirEnum(t *testing.T) {
	seeds := BuiltinPromptSeeds()
	for _, key := range []string{"auto", "pentest"} {
		if !strings.Contains(seeds[key], "pentest_dir_enum") {
			t.Fatalf("%s prompt does not mention pentest_dir_enum", key)
		}
	}
}

func TestDeferredSystem_AppendsSkillGuidance(t *testing.T) {
	const guidance = "<phase-knowledge-base phase=\"recon\">load a skill</phase-knowledge-base>"
	sys, boundary := deferredSystem("SYS", DeferredInfo{SkillGuidance: guidance})
	if boundary != len(sys) {
		t.Fatalf("boundary=%d want %d", boundary, len(sys))
	}
	joined := strings.Join(sys, "\n")
	if !strings.Contains(joined, guidance) {
		t.Fatalf("skill guidance missing from system prompt:\n%s", joined)
	}
}
