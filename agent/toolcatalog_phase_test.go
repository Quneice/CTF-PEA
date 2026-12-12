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

func TestAssetOpsToolBindings(t *testing.T) {
	byAgent := builtinToolsByAgent()
	names := func(agent string) map[string]bool {
		out := map[string]bool{}
		for _, tool := range byAgent[agent] {
			out[tool.Name()] = true
		}
		return out
	}

	exploit := names("exploit")
	for _, want := range []string{"record_access_path", "record_asset_credential", "upsert_asset_privilege", "upsert_asset_foothold"} {
		if !exploit[want] {
			t.Fatalf("exploit missing %s", want)
		}
	}
	planner := names("planner")
	if !planner["get_asset_360"] || !planner["list_access_paths"] || !planner["list_attack_steps"] {
		t.Fatalf("planner read bindings = %v", planner)
	}
	for _, write := range []string{
		"record_access_path", "update_access_path_status", "record_asset_credential",
		"upsert_asset_privilege", "upsert_asset_foothold", "record_attack_step",
	} {
		if planner[write] {
			t.Fatalf("planner must not have write tool %s", write)
		}
	}
	if !names("recon")["upsert_asset_status"] {
		t.Fatalf("recon missing upsert_asset_status")
	}
	if !names("asset_mapper")["get_asset_360"] || !names("asset_mapper")["list_asset_categories"] {
		t.Fatalf("asset_mapper read bindings = %v", names("asset_mapper"))
	}

	seeds := map[string]ToolSeed{}
	for _, seed := range BuiltinToolSeeds() {
		if _, dup := seeds[seed.Key]; dup {
			t.Fatalf("duplicate seed key %s", seed.Key)
		}
		seeds[seed.Key] = seed
	}
	for tool, agentKey := range map[string]string{
		"get_asset_360":       "planner",
		"record_access_path":  "exploit",
		"upsert_asset_status": "recon",
	} {
		seed, ok := seeds[tool]
		if !ok {
			t.Fatalf("missing seed %s", tool)
		}
		found := false
		for _, a := range seed.Agents {
			if a == agentKey {
				found = true
			}
		}
		if !found {
			t.Fatalf("seed %s agents = %v, want %s", tool, seed.Agents, agentKey)
		}
	}
}
