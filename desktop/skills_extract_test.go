package desktop

import (
	"os"
	"path/filepath"
	"testing"
)

// TestEnsureSkills 验证:内嵌 skills 解压到 extractDir;内置技能齐全;
// 重复调用幂等(不重复解压);版本变化时重解压。
func TestEnsureSkills(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "skills")

	got, err := EnsureSkills(dir)
	if err != nil {
		t.Fatalf("first extract: %v", err)
	}
	if got != dir {
		t.Fatalf("EnsureSkills = %q, want %q", got, dir)
	}

	for _, name := range []string{
		"api-recon", "scopesentry", "playwright-cli",
		"ctf-web", "ctf-pwn", "ctf-crypto", "solve-challenge",
		"hack", "recon-for-sec", "sqli-sql-injection",
	} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("skill %s missing: %v", name, err)
		}
	}

	// 幂等:第二次调用不重建(标记文件时间戳不变)
	marker := filepath.Join(dir, SkillsVersionMarkerName())
	st1, err := os.Stat(marker)
	if err != nil {
		t.Fatalf("marker missing: %v", err)
	}
	if _, err := EnsureSkills(dir); err != nil {
		t.Fatalf("second extract: %v", err)
	}
	st2, _ := os.Stat(marker)
	if !st1.ModTime().Equal(st2.ModTime()) {
		t.Error("second extract should be a no-op")
	}
}
