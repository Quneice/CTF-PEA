package nday

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// POC languages supported by the store and runner dispatch.
const (
	PocLanguagePython = "python"
	PocLanguageNuclei = "nuclei"
)

const pocSegmentMaxRunes = 120

var pocIllegalSegment = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)

// BuildPocRelPath mirrors the document library classification:
// <language>/<Z码_分类>/<S码_厂商>/<ND编号_文档名>.<ext>.
// A nil doc is a manual POC: its sanitized name plus a random suffix.
func BuildPocRelPath(doc *Doc, language, name string) string {
	ext := ".py"
	if language == PocLanguageNuclei {
		ext = ".yaml"
	}
	category := joinCodeName(doc, true)
	if category == "" {
		category = "Z000_未分类"
	}
	vendor := joinCodeName(doc, false)
	if vendor == "" {
		vendor = "S000_未指定厂商"
	}
	var base string
	if doc != nil {
		rawBase := strings.TrimSuffix(path.Base(doc.RelPath), path.Ext(doc.RelPath))
		base = sanitizePocSegment(rawBase)
		if base == "" {
			base = fmt.Sprintf("ND%03d_poc", doc.ID)
		} else if ndPrefix(path.Base(doc.RelPath)) == "" {
			base = fmt.Sprintf("ND%03d_%s", doc.ID, base)
		}
	} else {
		rawName := sanitizePocSegment(name)
		if rawName == "" {
			rawName = "poc"
		}
		base = rawName + "-" + randomHex(3)
	}
	return path.Join(language, category, vendor, base+ext)
}

func joinCodeName(doc *Doc, category bool) string {
	if doc == nil {
		return ""
	}
	code, name := doc.VendorCode, doc.Vendor
	if category {
		code, name = doc.CategoryCode, doc.Category
	}
	code = sanitizePocSegment(code)
	name = sanitizePocSegment(name)
	switch {
	case code != "" && name != "":
		return code + "_" + name
	case code != "":
		return code
	default:
		return name
	}
}

func sanitizePocSegment(s string) string {
	s = strings.TrimSpace(s)
	s = pocIllegalSegment.ReplaceAllString(s, "_")
	for strings.Contains(s, "__") {
		s = strings.ReplaceAll(s, "__", "_")
	}
	s = strings.Trim(s, " ._")
	if r := []rune(s); len(r) > pocSegmentMaxRunes {
		s = strings.Trim(string(r[:pocSegmentMaxRunes]), " ._")
	}
	return s
}

// SafePocPath joins a stored relative code_path with the POC directory and
// rejects absolute paths and traversal outside it.
func SafePocPath(pocsDir, rel string) (string, error) {
	if strings.TrimSpace(rel) == "" {
		return "", fmt.Errorf("nday: empty poc path")
	}
	native := filepath.FromSlash(rel)
	if filepath.IsAbs(native) || filepath.VolumeName(native) != "" ||
		strings.HasPrefix(native, string(os.PathSeparator)) {
		return "", fmt.Errorf("nday: absolute poc path rejected")
	}
	clean := filepath.Clean(native)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("nday: poc path escapes pocs directory")
	}
	return filepath.Join(pocsDir, clean), nil
}

func randomHex(bytesLen int) string {
	b := make([]byte, bytesLen)
	if _, err := rand.Read(b); err != nil {
		return "000000"
	}
	return hex.EncodeToString(b)
}

func docNDCode(doc *Doc) string {
	if doc == nil {
		return ""
	}
	if prefix := ndPrefix(path.Base(doc.RelPath)); prefix != "" {
		return prefix
	}
	return fmt.Sprintf("ND%03d", doc.ID)
}
