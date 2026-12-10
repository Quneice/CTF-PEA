package server

import (
	"context"
	"testing"
)

func TestSeedCtfSkillsEnablesAutoOnce(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	t.Cleanup(func() { m.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		cancel()
		s.Close()
	})

	auto, err := s.m.pg.GetAgentByKey("auto")
	if err != nil || auto == nil {
		t.Fatalf("auto agent: %v", err)
	}
	names, err := s.m.pg.AgentSkillNames(auto.ID)
	if err != nil {
		t.Fatal(err)
	}
	has := func(set []string, want string) bool {
		for _, s := range set {
			if s == want {
				return true
			}
		}
		return false
	}
	if !has(names, "ctf-web") || !has(names, "solve-challenge") {
		t.Fatalf("auto skills = %v, want bundled CTF skills", names)
	}

	// A deliberate user opt-out must survive the next startup.
	if err := s.m.pg.ToggleSkillVisibility(auto.ID, "ctf-web", false); err != nil {
		t.Fatal(err)
	}
	s.seedCtfSkills()
	names, _ = s.m.pg.AgentSkillNames(auto.ID)
	if has(names, "ctf-web") {
		t.Fatalf("seed re-enabled a disabled skill: %v", names)
	}
}
