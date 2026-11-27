package nday

import "fmt"

// FacetVendor is one vendor/system bucket inside a category.
type FacetVendor struct {
	Name  string `json:"name"`
	Code  string `json:"code,omitempty"`
	Count int    `json:"count"`
}

// FacetCategory is one top-level vulnerability category with its vendors.
type FacetCategory struct {
	Name    string        `json:"name"`
	Code    string        `json:"code,omitempty"`
	Count   int           `json:"count"`
	Vendors []FacetVendor `json:"vendors"`
}

// Facets is the category-vendor tree used by the GUI browser.
type Facets struct {
	Total      int             `json:"total"`
	Categories []FacetCategory `json:"categories"`
}

// Facets aggregates indexed docs by category and vendor. Docs without a
// vendor (root-level or category-level writeups) stay search-only because the
// search API cannot express "vendor is empty" as an exact filter.
func (s *Store) Facets() (Facets, error) {
	rows, err := s.db.Query(`
SELECT category, category_code, vendor, vendor_code, count(*)
FROM docs
WHERE vendor <> ''
GROUP BY category, category_code, vendor, vendor_code
ORDER BY category_code = '', category_code, category,
         vendor_code = '', vendor_code, vendor`)
	if err != nil {
		return Facets{}, fmt.Errorf("nday: facets: %w", err)
	}
	defer rows.Close()

	out := Facets{Categories: []FacetCategory{}}
	index := map[string]int{}
	for rows.Next() {
		var category, categoryCode, vendor, vendorCode string
		var count int
		if err := rows.Scan(&category, &categoryCode, &vendor, &vendorCode, &count); err != nil {
			return Facets{}, fmt.Errorf("nday: facets scan: %w", err)
		}
		key := categoryCode + "\x00" + category
		i, ok := index[key]
		if !ok {
			i = len(out.Categories)
			index[key] = i
			out.Categories = append(out.Categories, FacetCategory{
				Name: category, Code: categoryCode, Vendors: []FacetVendor{},
			})
		}
		out.Categories[i].Vendors = append(out.Categories[i].Vendors, FacetVendor{
			Name: vendor, Code: vendorCode, Count: count,
		})
		out.Categories[i].Count += count
		out.Total += count
	}
	if err := rows.Err(); err != nil {
		return Facets{}, err
	}
	return out, nil
}
