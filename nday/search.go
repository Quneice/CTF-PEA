package nday

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// ErrDocNotFound is returned by GetDoc for an unknown id.
var ErrDocNotFound = errors.New("nday: doc not found")

// SearchQuery narrows the document search.
type SearchQuery struct {
	Q        string
	Category string
	Vendor   string
	Source   string
	CVE      string
	Tag      string
	Page     int
	PageSize int
}

// DocSummary is a compact search hit (no full body).
type DocSummary struct {
	ID                     int64  `json:"id"`
	Title                  string `json:"title"`
	CVE                    string `json:"cve,omitempty"`
	Vendor                 string `json:"vendor,omitempty"`
	Category               string `json:"category,omitempty"`
	Source                 string `json:"source"`
	Excerpt                string `json:"excerpt"`
	HasRelated             bool   `json:"has_related"`
	MTime                  int64  `json:"mtime"`
	PocCount               int    `json:"poc_count"`
	LatestGenerationStatus string `json:"latest_generation_status,omitempty"`
}

// SearchResult is one page of hits plus the exact total.
type SearchResult struct {
	Total int          `json:"total"`
	Items []DocSummary `json:"items"`
}

// Search splits the query on whitespace and ANDs every term: terms with at least
// 3 runes use FTS5 trigram, shorter terms use LIKE across the indexed columns.
// FTS operators in user input are always quoted, never interpreted.
func (s *Store) Search(q SearchQuery) (SearchResult, error) {
	if q.Page <= 0 {
		q.Page = 1
	}
	if q.PageSize <= 0 {
		q.PageSize = 20
	}
	if q.PageSize > 100 {
		q.PageSize = 100
	}
	ftsTerms, likeTerms := splitSearchTerms(searchTerms(q.Q))
	useFTS := len(ftsTerms) > 0

	from := "docs d"
	var where []string
	var args []any
	if useFTS {
		from = "docs_fts JOIN docs d ON d.id=docs_fts.rowid"
		where = append(where, "docs_fts MATCH ?")
		args = append(args, ftsQuery(ftsTerms))
	}
	for _, term := range likeTerms {
		like := "%" + likeEsc(term) + "%"
		where = append(where, `(d.title LIKE ? ESCAPE '\' OR d.vendor LIKE ? ESCAPE '\' OR d.category LIKE ? ESCAPE '\' OR d.cve LIKE ? ESCAPE '\' OR d.tags LIKE ? ESCAPE '\' OR d.body LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like, like, like, like)
	}
	if v := strings.TrimSpace(q.Category); v != "" {
		where = append(where, "d.category = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(q.Vendor); v != "" {
		where = append(where, "d.vendor = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(q.Source); v != "" {
		where = append(where, "d.source = ?")
		args = append(args, v)
	}
	if v := strings.ToUpper(strings.TrimSpace(q.CVE)); v != "" {
		where = append(where, "upper(d.cve) = ?")
		args = append(args, v)
	}
	if v := strings.ToLower(strings.TrimSpace(q.Tag)); v != "" {
		where = append(where, `(',' || lower(d.tags) || ',') LIKE ? ESCAPE '\'`)
		args = append(args, "%,"+likeEsc(v)+",%")
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}

	var total int
	if err := s.db.QueryRow(`SELECT count(*) FROM `+from+whereSQL, args...).Scan(&total); err != nil {
		return SearchResult{}, fmt.Errorf("nday: count search: %w", err)
	}
	out := SearchResult{Total: total, Items: []DocSummary{}}
	if total == 0 {
		return out, nil
	}
	order := " ORDER BY d.mtime DESC, d.id DESC"
	if useFTS {
		order = " ORDER BY bm25(docs_fts), d.mtime DESC"
	}
	pageArgs := append(append([]any{}, args...), q.PageSize, (q.Page-1)*q.PageSize)
	rows, err := s.db.Query(`SELECT d.id,d.title,d.cve,d.vendor,d.category,d.source,d.excerpt,d.related_files,d.mtime,
(SELECT count(*) FROM pocs p WHERE p.doc_id=d.id),
COALESCE((SELECT status FROM generations g WHERE g.doc_id=d.id ORDER BY g.id DESC LIMIT 1),'')
FROM `+from+whereSQL+order+` LIMIT ? OFFSET ?`, pageArgs...)
	if err != nil {
		return SearchResult{}, fmt.Errorf("nday: search: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var item DocSummary
		var related string
		if err := rows.Scan(&item.ID, &item.Title, &item.CVE, &item.Vendor, &item.Category,
			&item.Source, &item.Excerpt, &related, &item.MTime, &item.PocCount, &item.LatestGenerationStatus); err != nil {
			return SearchResult{}, err
		}
		item.HasRelated = related != "" && related != "[]"
		out.Items = append(out.Items, item)
	}
	return out, rows.Err()
}

// Stats returns doc and POC counts for the status API.
func (s *Store) Stats() (docs, pocs int, err error) {
	err = s.db.QueryRow(`SELECT (SELECT count(*) FROM docs), (SELECT count(*) FROM pocs)`).Scan(&docs, &pocs)
	return
}

// CountPocRuns returns the number of recorded POC executions (tests/status).
func (s *Store) CountPocRuns() (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT count(*) FROM poc_runs`).Scan(&n)
	return n, err
}

// GetDoc returns the full indexed document (raw Markdown/YAML body included).
func (s *Store) GetDoc(id int64) (*Doc, error) {
	var d Doc
	var related string
	err := s.db.QueryRow(`SELECT id,source,category,category_code,vendor,vendor_code,title,cve,tags,
rel_path,body,excerpt,related_files,size,mtime FROM docs WHERE id=?1`, id).Scan(
		&d.ID, &d.Source, &d.Category, &d.CategoryCode, &d.Vendor, &d.VendorCode, &d.Title, &d.CVE,
		&d.Tags, &d.RelPath, &d.Body, &d.Excerpt, &related, &d.Size, &d.MTime)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrDocNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("nday: get doc: %w", err)
	}
	if related != "" {
		_ = json.Unmarshal([]byte(related), &d.RelatedFiles)
	}
	if d.RelatedFiles == nil {
		d.RelatedFiles = []string{}
	}
	if err := s.db.QueryRow(`SELECT count(*) FROM pocs WHERE doc_id=?1`, id).Scan(&d.PocCount); err != nil {
		return nil, fmt.Errorf("nday: count doc pocs: %w", err)
	}
	var genID int64
	genErr := s.db.QueryRow(`SELECT id FROM generations WHERE doc_id=?1 ORDER BY id DESC LIMIT 1`, id).Scan(&genID)
	switch {
	case genErr == nil:
		if g, err := s.GetGeneration(genID); err == nil {
			d.LatestGeneration = g
		}
	case errors.Is(genErr, sql.ErrNoRows):
	default:
		return nil, fmt.Errorf("nday: latest generation: %w", genErr)
	}
	return &d, nil
}

// searchTerms splits a query on whitespace and strips double quotes, which FTS5
// would otherwise interpret as syntax.
func searchTerms(q string) []string {
	fields := strings.Fields(q)
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		f = strings.ReplaceAll(f, `"`, "")
		if f != "" {
			out = append(out, f)
		}
	}
	return out
}

// splitSearchTerms routes each term to FTS5 trigram when it has at least 3
// runes, or to a LIKE constraint when it is shorter (trigram cannot match 1-2
// rune terms).
func splitSearchTerms(terms []string) (fts, like []string) {
	for _, t := range terms {
		if utf8.RuneCountInString(t) >= 3 {
			fts = append(fts, t)
		} else {
			like = append(like, t)
		}
	}
	return fts, like
}

// ftsQuery quotes each pre-cleaned term and ANDs them together.
func ftsQuery(terms []string) string {
	quoted := make([]string, 0, len(terms))
	for _, t := range terms {
		quoted = append(quoted, `"`+t+`"`)
	}
	return strings.Join(quoted, " AND ")
}

func likeEsc(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}
