package nday

import (
	"context"
	"os"
	"testing"
)

// TestSmokeRealLibrary is opt-in: it indexes the user's real Nday library
// read-only and only checks that the index is populated and searchable.
//
//	CTF_PENTEST_NDAY_SMOKE_DIR="C:\\Users\\HP\\Desktop\\安全方向\\漏洞复现案例" \
//	  go test ./nday -run TestSmokeRealLibrary -v -timeout 900s
func TestSmokeRealLibrary(t *testing.T) {
	root := os.Getenv("CTF_PENTEST_NDAY_SMOKE_DIR")
	if root == "" {
		t.Skip("set CTF_PENTEST_NDAY_SMOKE_DIR to run the real-library smoke test")
	}
	s := testStore(t)
	if err := s.Sync(context.Background(), root, nil); err != nil {
		t.Fatalf("sync real library: %v", err)
	}
	docs, pocs, err := s.Stats()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("indexed docs=%d pocs=%d", docs, pocs)
	if docs < 3000 {
		t.Fatalf("indexed only %d docs; expected a populated library", docs)
	}
	res, err := s.Search(SearchQuery{Q: "Confluence", Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total == 0 {
		t.Fatal("Confluence search returned no results")
	}
	res, err = s.Search(SearchQuery{Q: "信息泄漏", Page: 1, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total == 0 {
		t.Fatal("Chinese search returned no results")
	}
	facets, err := s.Facets()
	if err != nil {
		t.Fatal(err)
	}
	if facets.Total == 0 || len(facets.Categories) == 0 {
		t.Fatalf("facets are empty: %+v", facets)
	}
	t.Logf("facets total=%d categories=%d first=%s/%d vendors=%d",
		facets.Total, len(facets.Categories), facets.Categories[0].Name,
		facets.Categories[0].Count, len(facets.Categories[0].Vendors))
}
