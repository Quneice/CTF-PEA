package nday

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// ExportResult reports one mirror export run.
type ExportResult struct {
	Exported int      `json:"exported"`
	Errors   []string `json:"errors,omitempty"`
}

// ExportPocs copies every POC into dest using the same
// <language>/<Z分类>/<S厂商>/<ND编号_名称> layout. Existing files are never
// overwritten; collisions get a -2/-3 suffix. The original library is untouched.
func (s *Store) ExportPocs(dest string) (ExportResult, error) {
	dest = strings.TrimSpace(dest)
	if dest == "" {
		return ExportResult{}, fmt.Errorf("nday: export destination is required")
	}
	absDest, err := filepath.Abs(dest)
	if err != nil {
		return ExportResult{}, fmt.Errorf("nday: resolve export destination: %w", err)
	}
	if err := os.MkdirAll(absDest, 0o755); err != nil {
		return ExportResult{}, fmt.Errorf("nday: create export destination: %w", err)
	}
	pocs, err := s.listAllPocs()
	if err != nil {
		return ExportResult{}, err
	}
	out := ExportResult{}
	for _, poc := range pocs {
		rel, err := uniqueExportRelPath(absDest, exportPocRelPath(poc))
		if err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		src, err := SafePocPath(s.pocsDir, poc.CodePath)
		if err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		body, err := os.ReadFile(src)
		if err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		dst, err := SafePocPath(absDest, rel)
		if err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		if err := os.WriteFile(dst, body, 0o644); err != nil {
			out.Errors = append(out.Errors, fmt.Sprintf("POC %d: %v", poc.ID, err))
			continue
		}
		out.Exported++
	}
	return out, nil
}

func (s *Store) listAllPocs() ([]*Poc, error) {
	rows, err := s.db.Query(`SELECT ` + pocSelectCols + ` FROM pocs ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("nday: list pocs for export: %w", err)
	}
	defer rows.Close()
	out := []*Poc{}
	for rows.Next() {
		poc, err := scanPoc(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, poc)
	}
	return out, rows.Err()
}

func exportPocRelPath(poc *Poc) string {
	language := poc.Language
	if language == "" {
		language = PocLanguagePython
	}
	ext := ".py"
	if language == PocLanguageNuclei {
		ext = ".yaml"
	}
	category := pocClassificationSegment(poc.CategoryCode, poc.Category, "Z000_未分类")
	vendor := pocClassificationSegment(poc.VendorCode, poc.Vendor, "S000_未指定厂商")

	var base string
	if poc.DocID == 0 {
		name := sanitizePocSegment(poc.Name)
		if name == "" {
			name = "poc"
		}
		base = fmt.Sprintf("ND%03d_%s", poc.ID, name)
	} else {
		cleanPath := path.Base(filepath.ToSlash(poc.CodePath))
		base = sanitizePocSegment(strings.TrimSuffix(cleanPath, path.Ext(cleanPath)))
		if base == "" || base == "." {
			nd := sanitizePocSegment(poc.NDCode)
			if nd == "" {
				nd = fmt.Sprintf("ND%03d", poc.ID)
			}
			base = nd + "_" + sanitizePocSegment(poc.Name)
		}
	}
	return path.Join(language, category, vendor, base+ext)
}

func pocClassificationSegment(code, name, fallback string) string {
	code = sanitizePocSegment(code)
	name = sanitizePocSegment(name)
	switch {
	case code != "" && name != "":
		return code + "_" + name
	case code != "":
		return code
	case name != "":
		return name
	default:
		return fallback
	}
}

func uniqueExportRelPath(dest, rel string) (string, error) {
	ext := path.Ext(rel)
	stem := strings.TrimSuffix(rel, ext)
	candidate := rel
	for i := 2; i <= 1000; i++ {
		abs, err := SafePocPath(dest, candidate)
		if err != nil {
			return "", err
		}
		if _, err := os.Stat(abs); os.IsNotExist(err) {
			return candidate, nil
		}
		candidate = fmt.Sprintf("%s-%d%s", stem, i, ext)
	}
	return "", fmt.Errorf("cannot allocate export path for %s", rel)
}
