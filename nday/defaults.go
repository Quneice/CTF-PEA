package nday

import (
	"os"
	"path/filepath"
	"strings"
)

// defaultRootCandidates lists conventional Nday library locations relative to
// the user's home directory. The first existing directory wins.
var defaultRootCandidates = [][]string{
	{"Desktop", "安全方向", "漏洞复现案例"},
	{"Desktop", "漏洞复现案例"},
	{"漏洞复现案例"},
	{"nday"},
}

// DefaultRoot returns the first existing conventional Nday library directory,
// or "" when none exists. It honors CTF_PENTEST_NDAY_ROOT and never writes.
func DefaultRoot() string {
	if v := strings.TrimSpace(os.Getenv("CTF_PENTEST_NDAY_ROOT")); v != "" {
		if isDir(v) {
			return v
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return defaultRootFromHome(home)
}

func defaultRootFromHome(home string) string {
	if strings.TrimSpace(home) == "" {
		return ""
	}
	for _, parts := range defaultRootCandidates {
		path := filepath.Join(append([]string{home}, parts...)...)
		if isDir(path) {
			return path
		}
	}
	return ""
}

func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}
