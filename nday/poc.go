package nday

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// POC statuses.
const (
	PocStatusDraft = "draft"
	PocReady       = "ready"
	PocDisabled    = "disabled"
	PocInvalid     = "invalid"
)

// ErrPocNotFound is returned for an unknown POC id.
var ErrPocNotFound = errors.New("nday: poc not found")

// Poc is one generated/manual POC. Code is populated by GetPoc/CreatePoc/UpdatePoc.
type Poc struct {
	ID           int64      `json:"id"`
	DocID        int64      `json:"doc_id,omitempty"`
	Name         string     `json:"name"`
	Language     string     `json:"language"`
	CodePath     string     `json:"code_path"`
	CodeHash     string     `json:"code_hash"`
	Status       string     `json:"status"`
	Validation   string     `json:"validation"` // raw JSON ValidationResult
	Source       string     `json:"source"`
	CVE          string     `json:"cve,omitempty"`
	Product      string     `json:"product,omitempty"`
	Category     string     `json:"category,omitempty"`
	CategoryCode string     `json:"category_code,omitempty"`
	Vendor       string     `json:"vendor,omitempty"`
	VendorCode   string     `json:"vendor_code,omitempty"`
	NDCode       string     `json:"nd_code,omitempty"`
	Code         string     `json:"code,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	LastRunAt    *time.Time `json:"last_run_at,omitempty"`
	RunCount     int        `json:"run_count"`
}

// PocFilter narrows ListPocs.
type PocFilter struct {
	DocID    int64
	CVE      string
	Product  string
	Status   string
	Category string
	Vendor   string
	Language string
	Page     int
	PageSize int
}

const pocSelectCols = `id,COALESCE(doc_id,0),name,language,code_path,code_hash,status,validation,
COALESCE(source,''),COALESCE(cve,''),COALESCE(product,''),COALESCE(category,''),COALESCE(category_code,''),
COALESCE(vendor,''),COALESCE(vendor_code,''),COALESCE(nd_code,''),created_at,updated_at,last_run_at,run_count`

func scanPoc(scanner interface{ Scan(...any) error }) (*Poc, error) {
	p := &Poc{}
	var last sql.NullTime
	if err := scanner.Scan(&p.ID, &p.DocID, &p.Name, &p.Language, &p.CodePath, &p.CodeHash, &p.Status,
		&p.Validation, &p.Source, &p.CVE, &p.Product, &p.Category, &p.CategoryCode,
		&p.Vendor, &p.VendorCode, &p.NDCode, &p.CreatedAt, &p.UpdatedAt, &last, &p.RunCount); err != nil {
		return nil, err
	}
	if last.Valid {
		t := last.Time
		p.LastRunAt = &t
	}
	return p, nil
}

// CreatePoc writes the code file and inserts the POC. The status is derived from
// validation: ready when OK, otherwise invalid (still editable). The file path
// mirrors the source document's Z/S/ND classification.
func (s *Store) CreatePoc(docID int64, name, code, source, cve, product, language string, v ValidationResult) (*Poc, error) {
	if strings.TrimSpace(code) == "" {
		return nil, fmt.Errorf("nday: empty poc code")
	}
	switch language {
	case PocLanguagePython, PocLanguageNuclei:
	default:
		return nil, fmt.Errorf("nday: unsupported poc language %q", language)
	}
	if source == "" {
		source = "ai"
	}
	var doc *Doc
	if docID > 0 {
		d, err := s.GetDoc(docID)
		if err != nil {
			return nil, fmt.Errorf("nday: load poc document: %w", err)
		}
		doc = d
	}
	rel, err := s.uniquePocRelPath(BuildPocRelPath(doc, language, name))
	if err != nil {
		return nil, err
	}
	abs, err := SafePocPath(s.pocsDir, rel)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return nil, fmt.Errorf("nday: create poc dir: %w", err)
	}
	status := PocInvalid
	if v.OK {
		status = PocReady
	}
	hash := pocHash(code)
	if err := os.WriteFile(abs, []byte(code), 0o600); err != nil {
		return nil, fmt.Errorf("nday: write poc: %w", err)
	}
	raw, _ := json.Marshal(v)
	var category, categoryCode, vendor, vendorCode, ndCode string
	if doc != nil {
		category, categoryCode = doc.Category, doc.CategoryCode
		vendor, vendorCode = doc.Vendor, doc.VendorCode
		ndCode = docNDCode(doc)
	}
	var id int64
	err = s.db.QueryRow(`INSERT INTO pocs(doc_id,name,language,code_path,code_hash,status,validation,
source,cve,product,category,category_code,vendor,vendor_code,nd_code)
VALUES(NULLIF(?1,0),?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15) RETURNING id`,
		docID, name, language, rel, hash, status, string(raw), source,
		strings.TrimSpace(cve), strings.TrimSpace(product),
		category, categoryCode, vendor, vendorCode, ndCode).Scan(&id)
	if err != nil {
		_ = os.Remove(abs)
		return nil, fmt.Errorf("nday: insert poc: %w", err)
	}
	return s.GetPoc(id)
}

// uniquePocRelPath appends -2/-3 when a POC already owns the path.
func (s *Store) uniquePocRelPath(rel string) (string, error) {
	ext := filepath.Ext(rel)
	stem := strings.TrimSuffix(rel, ext)
	candidate := rel
	for i := 2; i <= 1000; i++ {
		var count int
		if err := s.db.QueryRow(`SELECT count(*) FROM pocs WHERE code_path=?1`, candidate).Scan(&count); err != nil {
			return "", fmt.Errorf("nday: check poc path: %w", err)
		}
		if count == 0 {
			abs, err := SafePocPath(s.pocsDir, candidate)
			if err != nil {
				return "", err
			}
			if _, err := os.Stat(abs); os.IsNotExist(err) {
				return candidate, nil
			}
		}
		candidate = fmt.Sprintf("%s-%d%s", stem, i, ext)
	}
	return "", fmt.Errorf("nday: cannot allocate poc path for %s", rel)
}

// GetPoc returns metadata plus the current code file.
func (s *Store) GetPoc(id int64) (*Poc, error) {
	p, err := scanPoc(s.db.QueryRow(`SELECT `+pocSelectCols+` FROM pocs WHERE id=?1`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrPocNotFound
	}
	if err != nil {
		return nil, err
	}
	abs, err := SafePocPath(s.pocsDir, p.CodePath)
	if err != nil {
		return nil, err
	}
	body, err := os.ReadFile(abs)
	if err != nil {
		return nil, fmt.Errorf("nday: read poc code: %w", err)
	}
	p.Code = string(body)
	return p, nil
}

// UpdatePoc rewrites the code file and metadata. Invalid code can never remain
// ready: status is forced to invalid.
func (s *Store) UpdatePoc(id int64, name, code, status string, v ValidationResult) (*Poc, error) {
	switch status {
	case PocStatusDraft, PocReady, PocDisabled, PocInvalid:
	default:
		return nil, fmt.Errorf("nday: invalid poc status %q", status)
	}
	if !v.OK && status == PocReady {
		status = PocInvalid
	}
	p, err := s.GetPoc(id)
	if err != nil {
		return nil, err
	}
	hash := pocHash(code)
	if strings.TrimSpace(code) != "" {
		abs, err := SafePocPath(s.pocsDir, p.CodePath)
		if err != nil {
			return nil, err
		}
		if err := os.WriteFile(abs, []byte(code), 0o600); err != nil {
			return nil, fmt.Errorf("nday: write poc: %w", err)
		}
	}
	raw, _ := json.Marshal(v)
	res, err := s.db.Exec(`UPDATE pocs SET name=?2,code_hash=?3,status=?4,validation=?5,
updated_at=CURRENT_TIMESTAMP WHERE id=?1`, id, name, hash, status, string(raw))
	if err != nil {
		return nil, fmt.Errorf("nday: update poc: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, fmt.Errorf("nday: poc not found")
	}
	return s.GetPoc(id)
}

// DeletePoc removes the code file and the POC row. poc_runs cascade, and the
// generation links are cleared explicitly (nuclei_poc_id has no FK).
func (s *Store) DeletePoc(id int64) error {
	p, err := scanPoc(s.db.QueryRow(`SELECT `+pocSelectCols+` FROM pocs WHERE id=?1`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return ErrPocNotFound
	}
	if err != nil {
		return fmt.Errorf("nday: load poc for delete: %w", err)
	}
	abs, err := SafePocPath(s.pocsDir, p.CodePath)
	if err != nil {
		return err
	}
	if err := os.Remove(abs); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("nday: remove poc file: %w", err)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE generations SET poc_id=NULL WHERE poc_id=?1`, id); err != nil {
		return fmt.Errorf("nday: clear generation link: %w", err)
	}
	if _, err := tx.Exec(`UPDATE generations SET nuclei_poc_id=NULL WHERE nuclei_poc_id=?1`, id); err != nil {
		return fmt.Errorf("nday: clear nuclei generation link: %w", err)
	}
	res, err := tx.Exec(`DELETE FROM pocs WHERE id=?1`, id)
	if err != nil {
		return fmt.Errorf("nday: delete poc: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrPocNotFound
	}
	return tx.Commit()
}

// CountPocsForDoc reports how many POCs belong to a document. Generation is
// refused while this is non-zero so one document cannot create duplicates.
func (s *Store) CountPocsForDoc(docID int64) (int, error) {
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM pocs WHERE doc_id=?1`, docID).Scan(&n); err != nil {
		return 0, fmt.Errorf("nday: count doc pocs: %w", err)
	}
	return n, nil
}

// ListPocs returns metadata (no code) newest first.
func (s *Store) ListPocs(filter PocFilter) ([]*Poc, error) {
	if filter.Page <= 0 {
		filter.Page = 1
	}
	if filter.PageSize <= 0 {
		filter.PageSize = 20
	}
	if filter.PageSize > 100 {
		filter.PageSize = 100
	}
	var where []string
	var args []any
	if filter.DocID > 0 {
		where = append(where, "doc_id = ?")
		args = append(args, filter.DocID)
	}
	if v := strings.ToUpper(strings.TrimSpace(filter.CVE)); v != "" {
		where = append(where, "upper(cve) = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Product); v != "" {
		where = append(where, "lower(product) = lower(?)")
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Status); v != "" {
		where = append(where, "status = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(filter.Category); v != "" {
		where = append(where, `lower(category) LIKE lower(?) ESCAPE '\'`)
		args = append(args, "%"+likeEsc(v)+"%")
	}
	if v := strings.TrimSpace(filter.Vendor); v != "" {
		where = append(where, `lower(vendor) LIKE lower(?) ESCAPE '\'`)
		args = append(args, "%"+likeEsc(v)+"%")
	}
	if v := strings.TrimSpace(filter.Language); v != "" {
		where = append(where, "language = ?")
		args = append(args, v)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = " WHERE " + strings.Join(where, " AND ")
	}
	pageArgs := append(append([]any{}, args...), filter.PageSize, (filter.Page-1)*filter.PageSize)
	rows, err := s.db.Query(`SELECT `+pocSelectCols+` FROM pocs`+whereSQL+` ORDER BY id DESC LIMIT ? OFFSET ?`, pageArgs...)
	if err != nil {
		return nil, fmt.Errorf("nday: list pocs: %w", err)
	}
	defer rows.Close()
	out := []*Poc{}
	for rows.Next() {
		p, err := scanPoc(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func pocHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}
