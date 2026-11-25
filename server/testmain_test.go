package server

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// TestMain SQLite 版:整个 server 测试进程共用一个临时库(替代上游共享 dev PG)。
func TestMain(m *testing.M) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(os.TempDir(), "ctf-pentest-server-test-"+strconv.Itoa(os.Getpid())+".db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	os.Setenv("CTF_PENTEST_SQLITE_DSN", dsn)
	os.Exit(m.Run())
}
