package nday

import (
	"context"
	"strings"
	"testing"
)

func syncFixture(t *testing.T, s *Store) string {
	t.Helper()
	root := fixtureLibrary(t)
	if err := s.Sync(context.Background(), root, nil); err != nil {
		t.Fatal(err)
	}
	return root
}

func docIDByRel(t *testing.T, s *Store, rel string) int64 {
	t.Helper()
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM docs WHERE rel_path=?1`, rel).Scan(&id); err != nil {
		t.Fatalf("doc %s: %v", rel, err)
	}
	return id
}

func TestNdaySearchChineseAndCVE(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)

	cases := []struct {
		name  string
		q     string
		title string
	}{
		{"english", "Confluence", "Confluence - Remote Code Execution"},
		{"chinese 4 chars", "信息泄漏", "CVE-2017-5487 用户信息泄漏"},
		{"chinese 2 chars fallback", "注入", "CVE-2017-5487 用户信息泄漏"},
		{"cve", "CVE-2017-5487", "CVE-2017-5487 用户信息泄漏"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := s.Search(SearchQuery{Q: tc.q, Page: 1, PageSize: 20})
			if err != nil {
				t.Fatal(err)
			}
			if res.Total == 0 || len(res.Items) == 0 {
				t.Fatalf("search %q returned no results", tc.q)
			}
			found := false
			for _, item := range res.Items {
				if item.Title == tc.title {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("search %q results = %+v, want title %q", tc.q, res.Items, tc.title)
			}
		})
	}
}

func TestNdaySearchMultiTermShortAndLong(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)

	cases := []struct {
		name  string
		q     string
		total int
		title string
	}{
		{"all short terms", "华天 注入", 1, "huatian-workFlowService-sqli"},
		{"short term with long fts term", "WordPress 注入", 1, "CVE-2017-5487 用户信息泄漏"},
		{"long chinese term plus short term", "SQL注入 泄漏", 1, "CVE-2017-5487 用户信息泄漏"},
		{"quoted long term plus short term", `"WordPress" 注入`, 1, "CVE-2017-5487 用户信息泄漏"},
		{"multiple long terms", "Confluence Remote", 1, "Confluence - Remote Code Execution"},
		{"terms in different docs do not match", "WordPress 华天", 0, ""},
		{"short terms in different docs do not match", "华天 泄漏", 0, ""},
		{"literal underscore in short term is escaped", "W_ 注入", 0, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, err := s.Search(SearchQuery{Q: tc.q, Page: 1, PageSize: 20})
			if err != nil {
				t.Fatal(err)
			}
			if res.Total != tc.total {
				t.Fatalf("search %q total = %d, want %d (items=%+v)", tc.q, res.Total, tc.total, res.Items)
			}
			if tc.title != "" && (len(res.Items) == 0 || res.Items[0].Title != tc.title) {
				t.Fatalf("search %q items = %+v, want title %q", tc.q, res.Items, tc.title)
			}
		})
	}
}

func TestNdaySearchFiltersAndPagination(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)

	res, err := s.Search(SearchQuery{Category: "内容管理系统 CMS", Page: 1, PageSize: 20})
	if err != nil || res.Total != 1 || res.Items[0].Vendor != "WordPress" {
		t.Fatalf("category filter = %+v, %v", res, err)
	}
	res, err = s.Search(SearchQuery{Vendor: "华天动力OA系统", Page: 1, PageSize: 20})
	if err != nil || res.Total != 1 || res.Items[0].Source != "writeup" {
		t.Fatalf("vendor filter = %+v, %v", res, err)
	}
	res, err = s.Search(SearchQuery{Source: "template", Page: 1, PageSize: 20})
	if err != nil || res.Total != 1 || res.Items[0].Title != "Confluence - Remote Code Execution" {
		t.Fatalf("source filter = %+v, %v", res, err)
	}
	res, err = s.Search(SearchQuery{Tag: "sqli", Page: 1, PageSize: 20})
	if err != nil || res.Total != 2 {
		t.Fatalf("tag filter = %+v, %v", res, err)
	}
	res, err = s.Search(SearchQuery{CVE: "CVE-2022-26134", Page: 1, PageSize: 20})
	if err != nil || res.Total != 1 {
		t.Fatalf("cve filter = %+v, %v", res, err)
	}

	all, err := s.Search(SearchQuery{Page: 1, PageSize: 20})
	if err != nil || all.Total != 4 || len(all.Items) != 4 {
		t.Fatalf("all docs = %+v, %v", all, err)
	}
	p1, err := s.Search(SearchQuery{Page: 1, PageSize: 1})
	if err != nil || len(p1.Items) != 1 {
		t.Fatalf("page 1 = %+v, %v", p1, err)
	}
	p2, err := s.Search(SearchQuery{Page: 2, PageSize: 1})
	if err != nil || len(p2.Items) != 1 {
		t.Fatalf("page 2 = %+v, %v", p2, err)
	}
	if p1.Items[0].ID == p2.Items[0].ID {
		t.Fatal("pagination returned the same row")
	}

	wp, err := s.Search(SearchQuery{Q: "WordPress", Page: 1, PageSize: 20})
	if err != nil || len(wp.Items) == 0 {
		t.Fatalf("wordpress search = %+v, %v", wp, err)
	}
	if !wp.Items[0].HasRelated {
		t.Fatal("wordpress doc should have a related py file")
	}
}

func TestNdaySearchQuotesFTSOperators(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)
	for _, q := range []string{`"`, `AND`, `*`, `:`, `CVE-2022-26134"`, `foo OR bar`, `NEAR(`} {
		if _, err := s.Search(SearchQuery{Q: q, Page: 1, PageSize: 20}); err != nil {
			t.Fatalf("search %q errored: %v", q, err)
		}
	}
}

func TestGetDocReturnsBodyAndRelated(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)
	rel := "Z200 内容管理系统 CMS/S1 WordPress/ND001 CVE-2017-5487 用户信息泄漏.md"
	doc, err := s.GetDoc(docIDByRel(t, s, rel))
	if err != nil {
		t.Fatal(err)
	}
	if doc == nil || !strings.Contains(doc.Body, "/wp-json/wp/v2/users/") {
		t.Fatalf("doc body missing payload: %+v", doc)
	}
	if len(doc.RelatedFiles) != 1 || !strings.Contains(doc.RelatedFiles[0], "ND001_WordPress-events.py") {
		t.Fatalf("related files = %v", doc.RelatedFiles)
	}
	if doc.Excerpt == "" {
		t.Fatal("excerpt is empty")
	}
	if _, err := s.GetDoc(999999); err == nil {
		t.Fatal("unknown doc should return an error")
	}
}

func TestSearchMarksDocsWithGeneratedPoc(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)
	first, err := s.Search(SearchQuery{Q: "Confluence", Page: 1, PageSize: 10})
	if err != nil || len(first.Items) != 1 {
		t.Fatalf("initial search = %+v, %v", first, err)
	}
	docID := first.Items[0].ID
	if first.Items[0].PocCount != 0 || first.Items[0].LatestGenerationStatus != "" {
		t.Fatalf("unexpected initial marks: %+v", first.Items[0])
	}
	if _, err := s.CreatePoc(docID, "marked", validPocFixture, "ai", "", "", PocLanguagePython, StaticValidate(validPocFixture)); err != nil {
		t.Fatal(err)
	}
	gen, err := s.CreateGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGeneration(gen.ID, GenInvalid, "[]", "", "静态校验未通过", nil, nil); err != nil {
		t.Fatal(err)
	}
	marked, err := s.Search(SearchQuery{Q: "Confluence", Page: 1, PageSize: 10})
	if err != nil || len(marked.Items) != 1 {
		t.Fatalf("marked search = %+v, %v", marked, err)
	}
	item := marked.Items[0]
	if item.PocCount != 1 || item.LatestGenerationStatus != GenInvalid {
		t.Fatalf("search marks = %+v", item)
	}
}
