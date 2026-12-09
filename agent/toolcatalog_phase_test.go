package agent

import "testing"

func TestBuiltinToolSeedsPhaseBindings(t *testing.T) {
	seeds := BuiltinToolSeeds()
	byKey := map[string]map[string]bool{}
	for _, s := range seeds {
		m := map[string]bool{}
		for _, a := range s.Agents {
			m[a] = true
		}
		byKey[s.Key] = m
	}
	has := func(tool, agent string) bool { return byKey[tool][agent] }

	for _, phase := range []string{"recon", "vuln_test", "exploit", "privesc", "lateral", "cleanup"} {
		if !has("record_fact", phase) {
			t.Fatalf("record_fact missing for %s", phase)
		}
	}
	for _, phase := range []string{"vuln_test", "exploit", "privesc", "lateral"} {
		if !has("report_finding", phase) {
			t.Fatalf("report_finding missing for %s", phase)
		}
	}
	for _, phase := range []string{"recon", "cleanup"} {
		if has("report_finding", phase) {
			t.Fatalf("report_finding must not bind %s", phase)
		}
	}
	for _, phase := range []string{"exploit", "lateral"} {
		if !has("register_pivot", phase) {
			t.Fatalf("register_pivot missing for %s", phase)
		}
	}
	for _, phase := range []string{"lateral", "cleanup"} {
		if !has("close_pivot", phase) {
			t.Fatalf("close_pivot missing for %s", phase)
		}
	}
}
