package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestPaths 验证桌面版数据目录与端口的派生规则(spec 全局约束:
// %APPDATA%/artex-desktop,SQLite 文件在其下,端口避开 Docker 版 8787/8788)。
func TestPaths(t *testing.T) {
	dir := DataDir()
	if !strings.HasSuffix(filepath.ToSlash(dir), "/artex-desktop") {
		t.Fatalf("DataDir 应以 artex-desktop 结尾,得到 %q", dir)
	}
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		t.Fatalf("DataDir 目录应已创建: %v", err)
	}

	if got := Addr(); got != "127.0.0.1:18787" {
		t.Fatalf("Addr() = %q, 要 127.0.0.1:18787", got)
	}
	if got := ProxyAddr(); got != "127.0.0.1:18788" {
		t.Fatalf("ProxyAddr() = %q, 要 127.0.0.1:18788", got)
	}

	want := filepath.Join(dir, "artex.db")
	if got := SQLitePath(); got != want {
		t.Fatalf("SQLitePath() = %q, 要 %q", got, want)
	}
}
