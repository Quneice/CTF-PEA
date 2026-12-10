package nday

import (
	"crypto/rand"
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

// Poc is one generated/manual POC. Code is populated by GetPoc/CreatePoc/UpdatePoc.
type Poc struct {
	ID         int64      `json:"id"`
	DocID      int64      `json:"doc_id,omitempty"`
	Name       string     `json:"name"`
	Language   string     `json:"language"`
	CodePath   string     `json:"code_path"`
	CodeHash   string     `json:"code_hash"`
	Status     string     `json:"status"`
	Validation string     `json:"validation"` // raw JSON ValidationResult
	Source     string     `json:"source"`
	CVE        string     `json:"cve,omitempty"`
	Product    string     `json:"product,omitempty"`
	Code       string     `json:"code,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	LastRunAt  *time.Time `json:"last_run_at,omitempty"`
	RunCount   int        `json:"run_count"`
}

// PocFilter narrows ListPocs.
type PocFilter struct {
	DocID    int64
	CVE      string
	Product  string
	Status   string
	Page     int
	PageSize int
}

const pocSelectCols = `id,COALESCE(doc_id,0),name,language,code_path,code_hash,status,validation,
COALESCE(source,''),COALESCE(cve,''),COALESCE(product,''),created_at,updated_at,last_run_at,run_count`

func scanPoc(scanner interface{ Scan(...any) error }) (*Poc, error) {
	p := &Poc{}
	var last sql.NullTime
	if err := scanner.Scan(&p.ID, &p.DocID, &p.Name, &p.Language, &p.CodePath, &p.CodeHash, &p.Status,
		&p.Validation, &p.Source, &p.CVE, &p.Product, &p.CreatedAt, &p.UpdatedAt, &last, &p.RunCount); err != nil {
		return nil, err
	}
	if last.Valid {
		t := last.Time
		p.LastRunAt = &t
	}
	return p, nil
}

// CreatePoc writes the code file and inserts the POC. The status is derived from
// validation: ready when OK, otherwise invalid (still editable).
func (s *Store) CreatePoc(docID int64, name, code, source, cve, product string, v ValidationResult) (*Poc, error) {
	if strings.TrimSpace(code) == "" {
		return nil, fmt.Errorf("nday: empty poc code")
	}
	if source == "" {
		source = "ai"
	}
	status := PocInvalid
	if v.OK {
		status = PocReady
	}
	hash := pocHash(code)
	fileName, err := randomPocName()
	if err != nil {
		return nil, err
	}
	path := filepath.Join(s.pocsDir, fileName)
	if err := os.WriteFile(path, []byte(code), 0o600); err != nil {
		return nil, fmt.Errorf("nday: write poc: %w", err)
	}
	raw, _ := json.Marshal(v)
	var id int64
	err = s.db.QueryRow(`INSERT INTO pocs(doc_id,name,language,code_path,code_hash,status,validation,source,cve,product)
VALUES(NULLIF(?1,0),?2,'python',?3,?4,?5,?6,?7,?8,?9) RETURNING id`,
		docID, name, fileName, hash, status, string(raw), source, strings.TrimSpace(cve), strings.TrimSpace(product)).Scan(&id)
	if err != nil {
		_ = os.Remove(path)
		return nil, fmt.Errorf("nday: insert poc: %w", err)
	}
	return s.GetPoc(id)
}

// GetPoc returns metadata plus the current code file.
func (s *Store) GetPoc(id int64) (*Poc, error) {
	p, err := scanPoc(s.db.QueryRow(`SELECT `+pocSelectCols+` FROM pocs WHERE id=?1`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("nday: poc not found")
	}
	if err != nil {
		return nil, err
	}
	body, err := os.ReadFile(filepath.Join(s.pocsDir, filepath.Base(p.CodePath)))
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
		if err := os.WriteFile(filepath.Join(s.pocsDir, filepath.Base(p.CodePath)), []byte(code), 0o600); err != nil {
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

func randomPocName() (string, error) {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("nday: random poc name: %w", err)
	}
	return hex.EncodeToString(b[:]) + ".py", nil
}
