package nday

import (
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestBuildPocRelPathPython(t *testing.T) {
	doc := &Doc{
		ID:           3,
		Category:     "后台管理系统",
		CategoryCode: "Z201",
		Vendor:       "银达汇智智慧综合管理平台",
		VendorCode:   "S15",
		RelPath:      "Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.md",
	}
	got := BuildPocRelPath(doc, PocLanguagePython, "ignored")
	want := "python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.py"
	if got != want {
		t.Fatalf("path = %q, want %q", got, want)
	}
}

func TestBuildPocRelPathDefaults(t *testing.T) {
	doc := &Doc{ID: 7, RelPath: "misc/no-nd.md"}
	got := BuildPocRelPath(doc, PocLanguageNuclei, "")
	want := "nuclei/Z000_未分类/S000_未指定厂商/ND007_no-nd.yaml"
	if got != want {
		t.Fatalf("path = %q, want %q", got, want)
	}
}

func TestBuildPocRelPathManual(t *testing.T) {
	got := BuildPocRelPath(nil, PocLanguagePython, "My POC/with:bad")
	pattern := `^python/Z000_未分类/S000_未指定厂商/My POC_with_bad-[0-9a-f]{6}\.py$`
	if !regexp.MustCompile(pattern).MatchString(got) {
		t.Fatalf("manual path = %q, want match %s", got, pattern)
	}
}

func TestSanitizePocSegment(t *testing.T) {
	got := sanitizePocSegment(`a<b>c:d"e/f\g|h?i*`)
	if got != "a_b_c_d_e_f_g_h_i" {
		t.Fatalf("sanitized = %q", got)
	}
	if sanitizePocSegment("..") != "" {
		t.Fatalf("dot segment not cleared: %q", sanitizePocSegment(".."))
	}
	if sanitizePocSegment("  名称 . ") != "名称" {
		t.Fatalf("trim = %q", sanitizePocSegment("  名称 . "))
	}
	long := strings.Repeat("中", 200)
	if n := len([]rune(sanitizePocSegment(long))); n != 120 {
		t.Fatalf("rune length = %d, want 120", n)
	}
}

func TestSafePocPathRejectsTraversal(t *testing.T) {
	dir := t.TempDir()
	if _, err := SafePocPath(dir, "../x.py"); err == nil {
		t.Fatal("parent traversal accepted")
	}
	if _, err := SafePocPath(dir, "a/../../x.py"); err == nil {
		t.Fatal("nested traversal accepted")
	}
	if _, err := SafePocPath(dir, string(filepath.Separator)+"abs.py"); err == nil {
		t.Fatal("rooted path accepted")
	}
	got, err := SafePocPath(dir, "python/a/b.py")
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(dir, "python", "a", "b.py")
	if got != want {
		t.Fatalf("safe path = %q, want %q", got, want)
	}
}
