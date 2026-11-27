package nday

import "testing"

func TestFacetsGroupsDocsByCategoryAndVendor(t *testing.T) {
	s := testStore(t)
	syncFixture(t, s)

	f, err := s.Facets()
	if err != nil {
		t.Fatal(err)
	}
	if f.Total != 3 || len(f.Categories) != 3 {
		t.Fatalf("facets total=%d categories=%+v, want 3 documented cases in 3 categories", f.Total, f.Categories)
	}
	byName := map[string]FacetCategory{}
	for _, cat := range f.Categories {
		byName[cat.Name] = cat
	}
	cms, ok := byName["内容管理系统 CMS"]
	if !ok || cms.Code != "Z200" || cms.Count != 1 || len(cms.Vendors) != 1 {
		t.Fatalf("CMS facet = %+v (present=%v)", cms, ok)
	}
	if v := cms.Vendors[0]; v.Name != "WordPress" || v.Code != "S1" || v.Count != 1 {
		t.Fatalf("CMS vendor = %+v", v)
	}
	wiki, ok := byName["知识共享WIKI"]
	if !ok || wiki.Code != "S12" || wiki.Count != 1 {
		t.Fatalf("wiki facet = %+v (present=%v)", wiki, ok)
	}
}
