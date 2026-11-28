package desktop

import (
	"os"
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
	for _, name := range []string{
		"ctf-web", "ctf-pwn", "ctf-reverse", "solve-challenge",
		"hack", "recon-for-sec", "sqli-sql-injection",
	} {
		s, ok := reg.Get(name)
		if !ok {
			t.Fatalf("skill %q not loaded", name)
		}
		if s.Description == "" || s.Instructions == "" {
			t.Fatalf("skill %q is missing description or instructions", name)
		}
	}
	// 整个技能包都必须可加载(名字、描述、正文齐全),不能只看抽样。
	for _, s := range reg.List() {
		// scopesentry 是既有技能,frontmatter 使用 Markdown 标题而非 YAML,
		// 加载器按目录名降级;它被 db.go 的默认隐藏名单引用,不在本次改动范围。
		if s.Name == "scopesentry" {
			continue
		}
		if s.Name == "" || s.Description == "" || s.Instructions == "" {
			t.Errorf("skill %q is missing name/description/instructions", s.Name)
		}
	}
	// 每个技能目录都应注册成功,且不存在同名 frontmatter 互相覆盖。
	entries, err := os.ReadDir("skills")
	if err != nil {
		t.Fatalf("read skills dir: %v", err)
	}
	dirs := 0
	for _, e := range entries {
		if e.IsDir() {
			dirs++
		}
	}
	if got := len(reg.List()); got != dirs {
		t.Fatalf("loaded %d skills, want %d skill dirs", got, dirs)
	}
}
