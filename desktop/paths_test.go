package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// isolateConfig 把 os.UserConfigDir 指向临时目录，避免测试碰真实 %APPDATA%。
func isolateConfig(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("AppData", root)
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("HOME", root)
	return root
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

// TestPaths 验证新数据目录、端口与数据库文件名。
func TestPaths(t *testing.T) {
	isolateConfig(t)

	dir := DataDir()
	if !strings.HasSuffix(filepath.ToSlash(dir), "/CTF-PENTEST") {
		t.Fatalf("DataDir 应以 CTF-PENTEST 结尾,得到 %q", dir)
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		t.Fatalf("DataDir 目录应已创建: %v", err)
	}

	if got := Addr(); got != "127.0.0.1:18887" {
		t.Fatalf("Addr() = %q, 要 127.0.0.1:18887", got)
	}
	if got := ProxyAddr(); got != "127.0.0.1:18888" {
		t.Fatalf("ProxyAddr() = %q, 要 127.0.0.1:18888", got)
	}

	want := filepath.Join(dir, "ctf-pentest.db")
	if got := SQLitePath(); got != want {
		t.Fatalf("SQLitePath() = %q, 要 %q", got, want)
	}
}

func TestAddrEnvOverrides(t *testing.T) {
	t.Setenv("CTF_PENTEST_ADDR", "127.0.0.1:19999")
	t.Setenv("CTF_PENTEST_PROXY_ADDR", "127.0.0.1:19998")
	if got := Addr(); got != "127.0.0.1:19999" {
		t.Fatalf("Addr() override = %q, 要 127.0.0.1:19999", got)
	}
	if got := ProxyAddr(); got != "127.0.0.1:19998" {
		t.Fatalf("ProxyAddr() override = %q, 要 127.0.0.1:19998", got)
	}
}

func TestDataDirMigratesLegacyDirectory(t *testing.T) {
	root := isolateConfig(t)
	oldDir := filepath.Join(root, "artex-desktop")
	writeFile(t, filepath.Join(oldDir, "skills", "a.md"), "skill")

	got := DataDir()
	want := filepath.Join(root, "CTF-PENTEST")
	if got != want {
		t.Fatalf("DataDir() = %q, 要 %q", got, want)
	}
	if _, err := os.Stat(filepath.Join(want, "skills", "a.md")); err != nil {
		t.Fatalf("迁移后 skills 文件丢失: %v", err)
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("旧目录应已被移走, stat err=%v", err)
	}
}

func TestDataDirKeepsNewWhenBothExist(t *testing.T) {
	root := isolateConfig(t)
	oldDir := filepath.Join(root, "artex-desktop")
	newDir := filepath.Join(root, "CTF-PENTEST")
	writeFile(t, filepath.Join(oldDir, "old.txt"), "old")
	writeFile(t, filepath.Join(newDir, "new.txt"), "new")

	if got := DataDir(); got != newDir {
		t.Fatalf("DataDir() = %q, 要 %q", got, newDir)
	}
	if _, err := os.Stat(filepath.Join(oldDir, "old.txt")); err != nil {
		t.Fatalf("新旧并存时不应动旧目录: %v", err)
	}
	if _, err := os.Stat(filepath.Join(newDir, "new.txt")); err != nil {
		t.Fatalf("新目录文件应保留: %v", err)
	}
}

func TestDataDirFallsBackToLegacyWhenRenameFails(t *testing.T) {
	root := isolateConfig(t)
	oldDir := filepath.Join(root, "artex-desktop")
	writeFile(t, filepath.Join(oldDir, "keep.txt"), "keep")

	orig := renamePath
	renamePath = func(string, string) error { return errors.New("locked") }
	t.Cleanup(func() { renamePath = orig })

	if got := DataDir(); got != oldDir {
		t.Fatalf("迁移失败应回退旧目录 %q, 得到 %q", oldDir, got)
	}
	if _, err := os.Stat(filepath.Join(oldDir, "keep.txt")); err != nil {
		t.Fatalf("回退后旧数据必须还在: %v", err)
	}
}

func TestKeyDirMigratesLegacyDirectory(t *testing.T) {
	root := isolateConfig(t)
	oldDir := filepath.Join(root, "artex-desktop-keys")
	writeFile(t, filepath.Join(oldDir, "jwt.key"), "key")

	got := KeyDir()
	want := filepath.Join(root, "CTF-PENTEST-keys")
	if got != want {
		t.Fatalf("KeyDir() = %q, 要 %q", got, want)
	}
	if _, err := os.Stat(filepath.Join(want, "jwt.key")); err != nil {
		t.Fatalf("迁移后 jwt.key 丢失: %v", err)
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("旧密钥目录应已被移走, stat err=%v", err)
	}
}

func TestSQLitePathMigratesLegacyDBAndSidecars(t *testing.T) {
	root := isolateConfig(t)
	newDir := filepath.Join(root, "CTF-PENTEST")
	writeFile(t, filepath.Join(newDir, "artex.db"), "main")
	writeFile(t, filepath.Join(newDir, "artex.db-wal"), "wal")
	writeFile(t, filepath.Join(newDir, "artex.db-shm"), "shm")

	got := SQLitePath()
	want := filepath.Join(newDir, "ctf-pentest.db")
	if got != want {
		t.Fatalf("SQLitePath() = %q, 要 %q", got, want)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if _, err := os.Stat(filepath.Join(newDir, "ctf-pentest.db"+suffix)); err != nil {
			t.Fatalf("新数据库文件 %s 不存在: %v", suffix, err)
		}
		if _, err := os.Stat(filepath.Join(newDir, "artex.db"+suffix)); !os.IsNotExist(err) {
			t.Fatalf("旧数据库文件 %s 应已被移走, stat err=%v", suffix, err)
		}
	}
}

func TestSQLitePathFallsBackToLegacyDBWhenRenameFails(t *testing.T) {
	root := isolateConfig(t)
	newDir := filepath.Join(root, "CTF-PENTEST")
	oldDB := filepath.Join(newDir, "artex.db")
	writeFile(t, oldDB, "main")

	orig := renamePath
	renamePath = func(string, string) error { return errors.New("locked") }
	t.Cleanup(func() { renamePath = orig })

	if got := SQLitePath(); got != oldDB {
		t.Fatalf("重命名失败应回退旧数据库 %q, 得到 %q", oldDB, got)
	}
	if _, err := os.Stat(oldDB); err != nil {
		t.Fatalf("回退后旧数据库必须还在: %v", err)
	}
}

// TestSQLitePathRollsBackSidecarsWhenMainRenameFails 覆盖部分成功后的回滚:
// WAL/SHM 已改名、主库改名失败时,必须把 sidecar 移回旧名,不能留下半套文件。
func TestSQLitePathRollsBackSidecarsWhenMainRenameFails(t *testing.T) {
	root := isolateConfig(t)
	newDir := filepath.Join(root, "CTF-PENTEST")
	oldDB := filepath.Join(newDir, "artex.db")
	writeFile(t, oldDB, "main")
	writeFile(t, oldDB+"-wal", "wal")
	writeFile(t, oldDB+"-shm", "shm")

	orig := renamePath
	calls := 0
	renamePath = func(from, to string) error {
		calls++
		if calls == 3 { // 顺序为 -wal、-shm、主库;第三次失败
			return errors.New("main db locked")
		}
		return os.Rename(from, to)
	}
	t.Cleanup(func() { renamePath = orig })

	if got := SQLitePath(); got != oldDB {
		t.Fatalf("主库改名失败应回退旧数据库 %q, 得到 %q", oldDB, got)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if _, err := os.Stat(oldDB + suffix); err != nil {
			t.Fatalf("回滚后旧文件 %s 必须还在: %v", suffix, err)
		}
		if _, err := os.Stat(filepath.Join(newDir, "ctf-pentest.db"+suffix)); !os.IsNotExist(err) {
			t.Fatalf("回滚后不应残留新文件 %s, stat err=%v", suffix, err)
		}
	}
}
