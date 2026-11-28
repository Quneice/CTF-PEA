package desktop

import (
	"testing"

	"github.com/Autumn-27/norma/skill"
)

// TestBundledSkillsLoad ensures the embedded CTF skill packages are valid
// agentskills.io documents, not just directories copied into the tree.
func TestBundledSkillsLoad(t *testing.T) {
	reg, err := skill.LoadDir("skills")
	if err != nil {
		t.Fatalf("load bundled skills: %v", err)
	}
	for _, name := range []string{"ctf-web", "ctf-pwn", "ctf-reverse", "solve-challenge"} {
		s, ok := reg.Get(name)
		if !ok {
			t.Fatalf("skill %q not loaded", name)
		}
		if s.Description == "" || s.Instructions == "" {
			t.Fatalf("skill %q is missing description or instructions", name)
		}
	}
}
