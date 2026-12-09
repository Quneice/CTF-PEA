package agent

import (
	"strings"
	"testing"
)

func TestPhaseSkillPolicyForPhaseAgent(t *testing.T) {
	got := PhaseSkillPolicy("recon", []string{"phase-recon-kb", "recon-and-methodology", "ctf-web"})
	for _, want := range []string{
		"<phase-knowledge-base", `phase="recon"`, "信息收集",
		`Skill("phase-recon-kb")`, "recon-and-methodology", "ctf-web",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("policy missing %q:\n%s", want, got)
		}
	}
}

func TestPhaseSkillPolicyHasEntryCallForEveryPhase(t *testing.T) {
	for _, phase := range PhaseAgentKeys {
		kb := PhaseKBName(phase)
		got := PhaseSkillPolicy(phase, []string{kb, "some-skill"})
		if !strings.Contains(got, `Skill("`+kb+`")`) {
			t.Fatalf("%s policy does not instruct Skill(%q):\n%s", phase, kb, got)
		}
	}
}

func TestPhaseSkillPolicyForGenericAgent(t *testing.T) {
	got := PhaseSkillPolicy("planner", []string{"hack", "solve-challenge"})
	if !strings.Contains(got, "<skill-usage-policy>") || !strings.Contains(got, "Skill(") {
		t.Fatalf("generic policy malformed:\n%s", got)
	}
	if strings.Contains(got, "<phase-knowledge-base") {
		t.Fatalf("generic agent should not get a phase KB block:\n%s", got)
	}
}

func TestPhaseSkillPolicyEmptyVisible(t *testing.T) {
	if got := PhaseSkillPolicy("recon", nil); got != "" {
		t.Fatalf("empty visible skills should produce no policy, got:\n%s", got)
	}
}

func TestPhasesForSkill(t *testing.T) {
	cases := map[string]string{
		"recon-and-methodology":      "recon",
		"sqli-sql-injection":         "vuln_test",
		"linux-privilege-escalation": "privesc",
		"ctf-web":                    "shared",
		"phase-lateral-kb":           "lateral",
	}
	for skill, want := range cases {
		phases := PhasesForSkill(skill)
		found := false
		for _, p := range phases {
			if p == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("PhasesForSkill(%q) = %v, want %q", skill, phases, want)
		}
	}
}

func TestPhaseSkillCatalogHasKBAndCleanup(t *testing.T) {
	for _, phase := range PhaseOrder {
		if phase == PhaseShared {
			continue
		}
		kb := PhaseKBName(phase)
		if kb == "" {
			t.Fatalf("no KB name for %s", phase)
		}
		found := false
		for _, s := range PhaseSkillCatalog[phase] {
			if s == kb {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s catalog missing KB %q", phase, kb)
		}
	}
	found := false
	for _, s := range PhaseSkillCatalog["cleanup"] {
		if s == "pentest-cleanup" {
			found = true
		}
	}
	if !found {
		t.Fatal("cleanup catalog missing pentest-cleanup")
	}
}
