package nday

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultRootFromHomePrefersNdayLibrary(t *testing.T) {
	home := t.TempDir()
	want := filepath.Join(home, "Desktop", "安全方向", "漏洞复现案例")
	if err := os.MkdirAll(want, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := defaultRootFromHome(home); got != want {
		t.Fatalf("defaultRootFromHome = %q, want %q", got, want)
	}
}

func TestDefaultRootFromHomeFallsBackToDesktopCopy(t *testing.T) {
	home := t.TempDir()
	want := filepath.Join(home, "Desktop", "漏洞复现案例")
	if err := os.MkdirAll(want, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := defaultRootFromHome(home); got != want {
		t.Fatalf("defaultRootFromHome = %q, want %q", got, want)
	}
}

func TestDefaultRootFromHomeEmptyWhenMissing(t *testing.T) {
	if got := defaultRootFromHome(t.TempDir()); got != "" {
		t.Fatalf("defaultRootFromHome = %q, want empty", got)
	}
}
