package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestFSListSkillsIncludesPhaseClassification(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "skills-phase.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer d.Close()
	dir := t.TempDir()
	for _, name := range []string{"sqli-sql-injection", "ctf-web", "my-custom"} {
		sub := filepath.Join(dir, name)
		if err := os.MkdirAll(sub, 0o755); err != nil {
			t.Fatal(err)
		}
		md := "---\nname: " + name + "\ndescription: test\n---\nbody"
		if err := os.WriteFile(filepath.Join(sub, "SKILL.md"), []byte(md), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	s := &Server{m: &Manager{pg: d}, skillDir: dir}
	rec := httptest.NewRecorder()
	s.fsListSkills(rec, httptest.NewRequest(http.MethodGet, "/api/skills", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Skills []struct {
			Name   string   `json:"name"`
			Phases []string `json:"phases"`
		} `json:"skills"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	got := map[string][]string{}
	for _, sk := range body.Skills {
		got[sk.Name] = sk.Phases
	}
	has := func(name, phase string) bool {
		for _, p := range got[name] {
			if p == phase {
				return true
			}
		}
		return false
	}
	if !has("sqli-sql-injection", "vuln_test") {
		t.Fatalf("sqli phases = %v", got["sqli-sql-injection"])
	}
	if !has("ctf-web", "shared") {
		t.Fatalf("ctf-web phases = %v", got["ctf-web"])
	}
	if len(got["my-custom"]) != 0 {
		t.Fatalf("custom skill should be unclassified, got %v", got["my-custom"])
	}
}
