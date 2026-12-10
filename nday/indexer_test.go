package nday

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "nday.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func mustWrite(t *testing.T, root, rel, body string) string {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func fixtureLibrary(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	mustWrite(t, root, "Z200 内容管理系统 CMS/S1 WordPress/ND001 CVE-2017-5487 用户信息泄漏.md",
		"# ND001 CVE-2017-5487 用户信息泄漏\n\npayload:\n\n```\n/wp-json/wp/v2/users/\n```\n\nWP_Query SQL注入\n")
	mustWrite(t, root, "Z200 内容管理系统 CMS/S1 WordPress/ND001_WordPress-events.py", "print('fixture')\n")
	mustWrite(t, root, "Z200 内容管理系统 CMS/S1 WordPress/assets/shot.png", "not-an-image")
	mustWrite(t, root, "Z200 内容管理系统 CMS/S1 WordPress/Untitled.md", "")
	mustWrite(t, root, "Z100办公自动化OA/S10华天动力OA系统/ND002 huatian-workFlowService-sqli.md",
		"# ND002\n\nPOST /OAapp/bfapp/buffalo/workFlowService\nSQL注入\n")
	mustWrite(t, root, "My_template/S12_知识共享WIKI/S2_Confluence/CVE-2022-26134.yaml",
		"id: CVE-2022-26134\n\ninfo:\n  name: Confluence - Remote Code Execution\n  severity: critical\n  classification:\n    cve-id: CVE-2022-26134\n    cwe-id: CWE-74\n")
	mustWrite(t, root, "Z004公共组件/S8_ApacheSolr/solr-9.10.0-src/solr/.asf.yaml",
		"github:\n  description: source repo metadata\n")
	mustWrite(t, root, "CRLF Injection导致的安全问题.md", "# CRLF\n\nheader injection\n")
	return root
}

func TestSyncIndexesMarkdownAndNuclei(t *testing.T) {
	s := testStore(t)
	root := fixtureLibrary(t)
	var phases []string
	if err := s.Sync(context.Background(), root, func(p Progress) {
		if p.Phase != "" && (len(phases) == 0 || phases[len(phases)-1] != p.Phase) {
			phases = append(phases, p.Phase)
		}
	}); err != nil {
		t.Fatalf("Sync: %v", err)
	}

	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM docs`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	// 3 writeups + 1 nuclei template; .asf.yaml, assets, Untitled/empty are skipped.
	if count != 4 {
		t.Fatalf("docs = %d, want 4", count)
	}

	type row struct {
		source, category, categoryCode, vendor, vendorCode, title, cve, tags, related string
	}
	get := func(rel string) row {
		var r row
		err := s.db.QueryRow(`SELECT source,category,category_code,vendor,vendor_code,title,cve,tags,related_files
FROM docs WHERE rel_path=?1`, filepath.ToSlash(rel)).Scan(
			&r.source, &r.category, &r.categoryCode, &r.vendor, &r.vendorCode, &r.title, &r.cve, &r.tags, &r.related)
		if err != nil {
			t.Fatalf("query %s: %v", rel, err)
		}
		return r
	}

	wp := get("Z200 内容管理系统 CMS/S1 WordPress/ND001 CVE-2017-5487 用户信息泄漏.md")
	if wp.source != "writeup" || wp.category != "内容管理系统 CMS" || wp.categoryCode != "Z200" ||
		wp.vendor != "WordPress" || wp.vendorCode != "S1" {
		t.Fatalf("wordpress metadata = %+v", wp)
	}
	if wp.title != "CVE-2017-5487 用户信息泄漏" {
		t.Fatalf("wordpress title = %q", wp.title)
	}
	if wp.cve != "CVE-2017-5487" || !strings.Contains(wp.tags, "sqli") {
		t.Fatalf("wordpress cve/tags = %q/%q", wp.cve, wp.tags)
	}
	if !strings.Contains(wp.related, "ND001_WordPress-events.py") {
		t.Fatalf("wordpress related files = %s", wp.related)
	}

	oa := get("Z100办公自动化OA/S10华天动力OA系统/ND002 huatian-workFlowService-sqli.md")
	if oa.category != "办公自动化OA" || oa.categoryCode != "Z100" || oa.vendor != "华天动力OA系统" || oa.vendorCode != "S10" {
		t.Fatalf("oa metadata = %+v", oa)
	}
	if !strings.Contains(oa.tags, "sqli") {
		t.Fatalf("oa tags = %q", oa.tags)
	}

	conf := get("My_template/S12_知识共享WIKI/S2_Confluence/CVE-2022-26134.yaml")
	if conf.source != "template" || conf.category != "知识共享WIKI" || conf.categoryCode != "S12" ||
		conf.vendor != "Confluence" || conf.vendorCode != "S2" {
		t.Fatalf("confluence metadata = %+v", conf)
	}
	if conf.title != "Confluence - Remote Code Execution" || conf.cve != "CVE-2022-26134" {
		t.Fatalf("confluence title/cve = %q/%q", conf.title, conf.cve)
	}

	rootDoc := get("CRLF Injection导致的安全问题.md")
	if rootDoc.category != "未分类" || rootDoc.vendor != "" {
		t.Fatalf("root doc metadata = %+v", rootDoc)
	}

	var skipped int
	if err := s.db.QueryRow(`SELECT count(*) FROM docs WHERE rel_path LIKE '%assets%' OR rel_path LIKE '%.asf.yaml' OR title='Untitled'`).Scan(&skipped); err != nil {
		t.Fatal(err)
	}
	if skipped != 0 {
		t.Fatalf("skipped files leaked into index: %d", skipped)
	}
	if len(phases) == 0 || phases[0] != "scan" {
		t.Fatalf("phases = %v, want scan first", phases)
	}
}

func TestSyncIsIncrementalAndRemovesDeletedDocs(t *testing.T) {
	s := testStore(t)
	root := fixtureLibrary(t)
	ctx := context.Background()
	if err := s.Sync(ctx, root, nil); err != nil {
		t.Fatal(err)
	}
	wpRel := "Z200 内容管理系统 CMS/S1 WordPress/ND001 CVE-2017-5487 用户信息泄漏.md"
	var firstID, firstMTime int64
	if err := s.db.QueryRow(`SELECT id,mtime FROM docs WHERE rel_path=?1`, wpRel).Scan(&firstID, &firstMTime); err != nil {
		t.Fatal(err)
	}

	// Unchanged second pass must not duplicate rows.
	if err := s.Sync(ctx, root, nil); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM docs`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 4 {
		t.Fatalf("after second sync docs = %d, want 4", count)
	}
	var secondID int64
	if err := s.db.QueryRow(`SELECT id FROM docs WHERE rel_path=?1`, wpRel).Scan(&secondID); err != nil {
		t.Fatal(err)
	}
	if secondID != firstID {
		t.Fatalf("unchanged sync recreated doc: %d -> %d", firstID, secondID)
	}

	// Modified file must update in place.
	wpPath := filepath.Join(root, filepath.FromSlash(wpRel))
	if err := os.WriteFile(wpPath, []byte("# updated\n\nupdated-body\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Minute)
	if err := os.Chtimes(wpPath, future, future); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(ctx, root, nil); err != nil {
		t.Fatal(err)
	}
	var body string
	if err := s.db.QueryRow(`SELECT body FROM docs WHERE id=?1`, firstID).Scan(&body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body, "updated-body") {
		t.Fatalf("modified doc body not refreshed: %q", body)
	}

	// Deleted file must be removed from docs and FTS.
	oaRel := "Z100办公自动化OA/S10华天动力OA系统/ND002 huatian-workFlowService-sqli.md"
	if err := os.Remove(filepath.Join(root, filepath.FromSlash(oaRel))); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(ctx, root, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRow(`SELECT count(*) FROM docs`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 3 {
		t.Fatalf("after delete docs = %d, want 3", count)
	}
	var fts int
	if err := s.db.QueryRow(`SELECT count(*) FROM docs_fts WHERE docs_fts MATCH 'buffalo'`).Scan(&fts); err != nil {
		t.Fatal(err)
	}
	if fts != 0 {
		t.Fatalf("deleted doc still in fts: %d", fts)
	}
}

func TestParseCategoryVendorHandlesUnderscoreAndSpace(t *testing.T) {
	cases := []struct{ rel, cat, catCode, vendor, vendorCode string }{
		{"Z200 内容管理系统 CMS/S1 WordPress/x.md", "内容管理系统 CMS", "Z200", "WordPress", "S1"},
		{"My_template/S12_知识共享WIKI/S2_Confluence/x.yaml", "知识共享WIKI", "S12", "Confluence", "S2"},
		{"Z100办公自动化OA/S10华天动力OA系统/x.md", "办公自动化OA", "Z100", "华天动力OA系统", "S10"},
		{"loose.md", "未分类", "", "", ""},
	}
	for _, tc := range cases {
		cat, catCode, vendor, vendorCode := parseCategoryVendor("/root", tc.rel)
		if cat != tc.cat || catCode != tc.catCode || vendor != tc.vendor || vendorCode != tc.vendorCode {
			t.Errorf("parseCategoryVendor(%q) = %q/%q/%q/%q, want %q/%q/%q/%q",
				tc.rel, cat, catCode, vendor, vendorCode, tc.cat, tc.catCode, tc.vendor, tc.vendorCode)
		}
	}
}
