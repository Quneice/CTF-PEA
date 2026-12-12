package server

import (
	"net/url"
	"testing"
)

func TestFindingFilterFromQueryCompany(t *testing.T) {
	if f := findingFilterFromQuery(url.Values{"company_id": []string{"7"}}); f.CompanyID != 7 {
		t.Fatalf("company_id=7 → %d", f.CompanyID)
	}
	for _, raw := range []string{"", "0", "-3", "abc"} {
		if f := findingFilterFromQuery(url.Values{"company_id": []string{raw}}); f.CompanyID != 0 {
			t.Fatalf("company_id=%q → %d, want 0", raw, f.CompanyID)
		}
	}
}
