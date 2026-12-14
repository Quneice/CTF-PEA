package nday

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestExportPocsMirrorsClassification(t *testing.T) {
	s := testStore(t)
	docID := seedDoc(t, s)
	if _, err := s.CreatePoc(docID, "py", validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreatePoc(docID, "nuclei", testNucleiPoc, "ai", "", "", PocLanguageNuclei, ValidateNucleiYAML(testNucleiPoc)); err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	res, err := s.ExportPocs(dest)
	if err != nil {
		t.Fatal(err)
	}
	if res.Exported != 2 || len(res.Errors) != 0 {
		t.Fatalf("export result = %+v", res)
	}
	cases := []struct{ rel, content string }{
		{"python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence.py", validPocFixture},
		{"nuclei/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence.yaml", testNucleiPoc},
	}
	for _, tc := range cases {
		body, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(tc.rel)))
		if err != nil {
			t.Fatalf("read %s: %v", tc.rel, err)
		}
		if string(body) != tc.content {
			t.Fatalf("content mismatch for %s", tc.rel)
		}
	}

	if _, err := s.ExportPocs(dest); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{
		"python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence-2.py",
		"nuclei/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_confluence-2.yaml",
	} {
		if _, err := os.Stat(filepath.Join(dest, filepath.FromSlash(rel))); err != nil {
			t.Fatalf("second export missing %s: %v", rel, err)
		}
	}
}

func TestExportPocsManualFallback(t *testing.T) {
	s := testStore(t)
	poc, err := s.CreatePoc(0, "manual poc", validPocFixture, "manual", "", "", PocLanguagePython, StaticValidate(validPocFixture))
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	res, err := s.ExportPocs(dest)
	if err != nil || res.Exported != 1 {
		t.Fatalf("export = %+v, %v", res, err)
	}
	want := filepath.Join(dest, "python", "Z000_未分类", "S000_未指定厂商", fmt.Sprintf("ND%03d_manual poc.py", poc.ID))
	if _, err := os.Stat(want); err != nil {
		t.Fatalf("manual export missing %s: %v", want, err)
	}
}
