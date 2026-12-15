package nday

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const maxIndexFileSize = 2 << 20 // 2 MiB

// Doc is one indexed writeup or nuclei template.
type Doc struct {
	ID           int64    `json:"id"`
	Source       string   `json:"source"`
	Category     string   `json:"category"`
	CategoryCode string   `json:"category_code"`
	Vendor       string   `json:"vendor"`
	VendorCode   string   `json:"vendor_code"`
	Title        string   `json:"title"`
	CVE          string   `json:"cve"`
	Tags         string   `json:"tags"`
	RelPath      string   `json:"rel_path"`
	Body         string   `json:"body"`
	Excerpt      string   `json:"excerpt"`
	RelatedFiles []string `json:"related_files"`
	Size         int64    `json:"size"`
	MTime        int64    `json:"mtime"`
	// Generated-POC marks populated by GetDoc (not part of the indexed row).
	PocCount         int         `json:"poc_count"`
	LatestGeneration *Generation `json:"latest_generation,omitempty"`
}

// Progress is emitted during a sync. Err is per-file and non-fatal.
type Progress struct {
	Phase   string
	Total   int
	Done    int
	Current string
	Err     string
}

var skipDirs = map[string]bool{
	"assets": true, ".git": true, "node_modules": true, ".obsidian": true,
	"src": true, "target": true, "build": true, "dist": true, "vendor": true,
}

type candidate struct {
	abs   string
	rel   string
	dir   string
	ext   string
	size  int64
	mtime int64
}

// Sync scans root and upserts the index. It is incremental by rel_path/size/mtime
// and removes rows whose files no longer exist. Per-file failures are reported in
// Progress and do not abort the whole build; walk/DB failures do.
func (s *Store) Sync(ctx context.Context, root string, progress func(Progress)) error {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return fmt.Errorf("nday: resolve root: %w", err)
	}
	st, err := os.Stat(absRoot)
	if err != nil {
		return fmt.Errorf("nday: stat root: %w", err)
	}
	if !st.IsDir() {
		return fmt.Errorf("nday: root is not a directory: %s", absRoot)
	}
	emit := func(p Progress) {
		if progress != nil {
			progress(p)
		}
	}
	emit(Progress{Phase: "scan"})
	files, siblings, err := walkLibrary(absRoot)
	if err != nil {
		return err
	}
	emit(Progress{Phase: "index", Total: len(files)})

	docs := make([]Doc, 0, len(files))
	for i, c := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		p := Progress{Phase: "index", Total: len(files), Done: i + 1, Current: c.rel}
		switch c.ext {
		case ".py":
			emit(p) // related-file metadata only; never indexed/executed
			continue
		}
		body, err := os.ReadFile(c.abs)
		if err != nil {
			p.Err = err.Error()
			emit(p)
			continue
		}
		if len(bytes.TrimSpace(body)) == 0 {
			emit(p)
			continue
		}
		if (c.ext == ".yaml" || c.ext == ".yml") && !isNucleiTemplate(body) {
			emit(p)
			continue
		}
		doc := parseDoc(c, body, siblings[c.dir])
		if strings.TrimSpace(doc.Title) == "" || strings.TrimSpace(doc.Body) == "" {
			emit(p)
			continue
		}
		docs = append(docs, doc)
		emit(p)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("nday: begin index tx: %w", err)
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO docs(
source,category,category_code,vendor,vendor_code,title,cve,tags,rel_path,size,mtime,body,excerpt,related_files)
VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
ON CONFLICT(rel_path) DO UPDATE SET
 source=excluded.source, category=excluded.category, category_code=excluded.category_code,
 vendor=excluded.vendor, vendor_code=excluded.vendor_code, title=excluded.title, cve=excluded.cve,
 tags=excluded.tags, size=excluded.size, mtime=excluded.mtime, body=excluded.body,
 excerpt=excluded.excerpt, related_files=excluded.related_files`)
	if err != nil {
		return fmt.Errorf("nday: prepare upsert: %w", err)
	}
	defer stmt.Close()
	seen := make(map[string]bool, len(docs))
	for _, d := range docs {
		related, _ := json.Marshal(d.RelatedFiles)
		if related == nil {
			related = []byte("[]")
		}
		if _, err := stmt.ExecContext(ctx, d.Source, d.Category, d.CategoryCode, d.Vendor, d.VendorCode,
			d.Title, d.CVE, d.Tags, d.RelPath, d.Size, d.MTime, d.Body, d.Excerpt, string(related)); err != nil {
			return fmt.Errorf("nday: upsert %s: %w", d.RelPath, err)
		}
		seen[d.RelPath] = true
	}
	rows, err := tx.QueryContext(ctx, `SELECT rel_path FROM docs`)
	if err != nil {
		return fmt.Errorf("nday: list stale docs: %w", err)
	}
	var stale []string
	for rows.Next() {
		var rel string
		if err := rows.Scan(&rel); err != nil {
			rows.Close()
			return err
		}
		if !seen[rel] {
			stale = append(stale, rel)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, rel := range stale {
		if _, err := tx.ExecContext(ctx, `DELETE FROM docs WHERE rel_path=?1`, rel); err != nil {
			return fmt.Errorf("nday: delete stale %s: %w", rel, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("nday: commit index: %w", err)
	}
	emit(Progress{Phase: "done", Total: len(files), Done: len(files)})
	return nil
}

func walkLibrary(root string) ([]candidate, map[string][]candidate, error) {
	var files []candidate
	siblings := map[string][]candidate{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path == root {
				return err
			}
			return nil // skip unreadable entry
		}
		if d.IsDir() {
			if path != root && skipDirs[strings.ToLower(d.Name())] {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if ext != ".md" && ext != ".yaml" && ext != ".yml" && ext != ".py" {
			return nil
		}
		if strings.EqualFold(d.Name(), "Untitled.md") {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() == 0 || info.Size() > maxIndexFileSize {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		dir := filepath.ToSlash(filepath.Dir(rel))
		if dir == "." {
			dir = ""
		}
		c := candidate{abs: path, rel: rel, dir: dir, ext: ext, size: info.Size(), mtime: info.ModTime().Unix()}
		files = append(files, c)
		siblings[dir] = append(siblings[dir], c)
		return nil
	})
	sort.Slice(files, func(i, j int) bool { return files[i].rel < files[j].rel })
	return files, siblings, err
}

func parseDoc(c candidate, body []byte, siblings []candidate) Doc {
	cleanBody := strings.ToValidUTF8(string(body), "�")
	category, categoryCode, vendor, vendorCode := parseCategoryVendor("", c.rel)
	base := strings.TrimSuffix(filepath.Base(c.rel), filepath.Ext(c.rel))
	source := "writeup"
	if c.ext == ".yaml" || c.ext == ".yml" {
		source = "template"
	}
	title := stripNDPrefix(base)
	if source == "template" {
		if name := nucleiName(cleanBody); name != "" {
			title = name
		}
	}
	var related []string
	prefix := ndPrefix(base)
	for _, sib := range siblings {
		if sib.rel == c.rel {
			continue
		}
		if sib.ext != ".py" && sib.ext != ".yaml" && sib.ext != ".yml" {
			continue
		}
		sibBase := strings.TrimSuffix(filepath.Base(sib.rel), filepath.Ext(sib.rel))
		match := false
		if prefix != "" {
			match = strings.HasPrefix(sibBase, prefix)
		}
		if !match && sibBase == base {
			match = true
		}
		if match {
			related = append(related, sib.rel)
		}
	}
	sort.Strings(related)
	return Doc{
		Source: source, Category: category, CategoryCode: categoryCode, Vendor: vendor, VendorCode: vendorCode,
		Title: title, CVE: extractCVE(base + "\n" + cleanBody), Tags: extractTags(title + "\n" + cleanBody),
		RelPath: c.rel, Body: cleanBody, Excerpt: makeExcerpt(cleanBody), RelatedFiles: related,
		Size: c.size, MTime: c.mtime,
	}
}

var codeNameRe = regexp.MustCompile(`^([ZS]\d+)[_\s]*(.*)$`)

func parseCategoryVendor(_ string, rel string) (category, categoryCode, vendor, vendorCode string) {
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) <= 1 || parts[0] == "" {
		return "未分类", "", "", ""
	}
	start := 0
	if parts[0] == "My_template" {
		start = 1
	}
	if start >= len(parts) || parts[start] == "" {
		return "未分类", "", "", ""
	}
	catName, catCode := splitCodeName(parts[start])
	if catName == "" {
		catName = parts[start]
	}
	if catName == "" {
		catName = "未分类"
	}
	if start+1 >= len(parts) {
		return catName, catCode, "", ""
	}
	venName, venCode := splitCodeName(parts[start+1])
	if venName == "" {
		venName = parts[start+1]
	}
	return catName, catCode, venName, venCode
}

func splitCodeName(seg string) (name, code string) {
	if m := codeNameRe.FindStringSubmatch(seg); m != nil {
		return strings.TrimSpace(m[2]), m[1]
	}
	return seg, ""
}

var ndPrefixRe = regexp.MustCompile(`^(?i)(ND\d+)`)

func ndPrefix(base string) string {
	if m := ndPrefixRe.FindStringSubmatch(base); m != nil {
		return strings.ToUpper(m[1])
	}
	return ""
}

var ndTitleRe = regexp.MustCompile(`^(?i)ND\d+[\s_-]+(.*)$`)

func stripNDPrefix(base string) string {
	if m := ndTitleRe.FindStringSubmatch(base); m != nil && strings.TrimSpace(m[1]) != "" {
		return strings.TrimSpace(m[1])
	}
	return base
}

var cveRe = regexp.MustCompile(`(?i)\b(CVE-\d{4}-\d{4,}|CNVD-\d{4}-\d+)\b`)

func extractCVE(s string) string {
	if m := cveRe.FindStringSubmatch(s); m != nil {
		return strings.ToUpper(m[1])
	}
	return ""
}

func isNucleiTemplate(body []byte) bool {
	var hasID, hasInfo bool
	for _, line := range strings.Split(string(body), "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "id:") {
			hasID = true
		}
		if strings.HasPrefix(line, "info:") {
			hasInfo = true
		}
		if hasID && hasInfo {
			return true
		}
	}
	return false
}

var nucleiNameRe = regexp.MustCompile(`(?m)^\s{2}name:\s*(.+)$`)

func nucleiName(body string) string {
	if m := nucleiNameRe.FindStringSubmatch(body); m != nil {
		return strings.Trim(strings.TrimSpace(m[1]), `"'`)
	}
	return ""
}

var tagRules = []struct {
	tag     string
	needles []string
}{
	{"rce", []string{"rce", "命令执行", "代码执行", "remote code", "code execution"}},
	{"sqli", []string{"sqli", "sql注入", "sql injection", "sql 注入"}},
	{"xss", []string{"xss"}},
	{"ssrf", []string{"ssrf"}},
	{"upload", []string{"upload", "文件上传"}},
	{"lfi", []string{"lfi", "fileread", "file read", "文件读取", "任意文件读取"}},
	{"unauth", []string{"unauth", "未授权"}},
	{"deserialization", []string{"deserial", "反序列化"}},
	{"redirect", []string{"redirect", "跳转"}},
	{"infoleak", []string{"infoleak", "info leak", "信息泄漏", "信息泄露"}},
	{"csrf", []string{"csrf"}},
	{"xxe", []string{"xxe"}},
	{"traversal", []string{"traversal", "目录穿越", "路径穿越"}},
}

func extractTags(s string) string {
	lower := strings.ToLower(s)
	var tags []string
	for _, rule := range tagRules {
		for _, n := range rule.needles {
			if strings.Contains(lower, n) {
				tags = append(tags, rule.tag)
				break
			}
		}
	}
	return strings.Join(tags, ",")
}

func makeExcerpt(body string) string {
	var b strings.Builder
	for _, line := range strings.Split(body, "\n") {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "![") || strings.HasPrefix(trim, "```") {
			continue
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	s := strings.Join(strings.Fields(b.String()), " ")
	r := []rune(s)
	if len(r) > 300 {
		return string(r[:300]) + "…"
	}
	return s
}
