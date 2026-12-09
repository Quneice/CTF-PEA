package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func newPhaseSeedServer(t *testing.T) (*Server, *db.DB, string) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "phase-seed.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	skillDir := t.TempDir()
	s := &Server{m: &Manager{pg: d}, skillDir: skillDir}
	return s, d, skillDir
}

func TestSeedPhaseAgentToolBindingsIdempotent(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := d.SeedTool("record_fact", "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := d.SeedTool("report_finding", "", json.RawMessage(`{}`), json.RawMessage(`["worker"]`)); err != nil {
		t.Fatal(err)
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	if err := s.seedPhaseAgentToolBindings(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	var raw []byte
	if err := d.QueryRow(`SELECT agents FROM tools WHERE key='record_fact'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var agents []string
	if err := json.Unmarshal(raw, &agents); err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, a := range agents {
		if a == "recon" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("recon appears %d times in %v", count, agents)
	}
}

func TestSeedPhaseAgentSkillsIdempotent(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	if err := s.seedPhaseAgentSkills(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	var first int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon'`).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if first == 0 {
		t.Fatal("no skills seeded for recon")
	}
	if err := s.seedPhaseAgentSkills(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	var second int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon'`).Scan(&second); err != nil {
		t.Fatal(err)
	}
	if second != first {
		t.Fatalf("skill rows changed: %d -> %d", first, second)
	}
	var visible int
	if err := d.QueryRow(`SELECT count(*) FROM agent_skill_visibility v JOIN agents a ON a.id=v.agent_id WHERE a.key='recon' AND v.skill_name='recon-and-methodology'`).Scan(&visible); err != nil {
		t.Fatal(err)
	}
	if visible != 1 {
		t.Fatal("recon-and-methodology not visible to recon")
	}
}

func TestSeedCleanupSkillOnlyIfMissing(t *testing.T) {
	s, d, dir := newPhaseSeedServer(t)
	if err := s.seedCleanupSkill(); err != nil {
		t.Fatalf("first seed: %v", err)
	}
	path := filepath.Join(dir, "pentest-cleanup", "SKILL.md")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("cleanup skill not written: %v", err)
	}
	if !strings.Contains(string(data), "name: pentest-cleanup") {
		t.Fatalf("unexpected skill content: %s", data)
	}
	const custom = "---\nname: pentest-cleanup\ndescription: custom\n---\nkeep me"
	if err := os.WriteFile(path, []byte(custom), 0o644); err != nil {
		t.Fatal(err)
	}
	// Reset the one-shot flag so the seed runs again; existing content must survive.
	if err := d.SetSetting("phase_agents_cleanup_skill_v1", "false"); err != nil {
		t.Fatal(err)
	}
	if err := s.seedCleanupSkill(); err != nil {
		t.Fatalf("second seed: %v", err)
	}
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != custom {
		t.Fatalf("existing skill was overwritten:\n%s", data)
	}
}
