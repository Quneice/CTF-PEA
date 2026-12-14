package nday

import (
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Generation statuses.
const (
	GenQueued     = "queued"
	GenRunning    = "running"
	GenEligible   = "eligible"
	GenIneligible = "ineligible"
	GenInvalid    = "invalid"
	GenFailed     = "failed"
)

// Generation is one async AI-POC attempt for a document.
type Generation struct {
	ID          int64      `json:"id"`
	DocID       int64      `json:"doc_id"`
	Status      string     `json:"status"`
	Missing     string     `json:"missing"`
	Reason      string     `json:"reason"`
	PocID       *int64     `json:"poc_id,omitempty"`
	NucleiPocID *int64     `json:"nuclei_poc_id,omitempty"`
	Error       string     `json:"error,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	FinishedAt  *time.Time `json:"finished_at,omitempty"`
}

// CreateGeneration records a queued attempt.
func (s *Store) CreateGeneration(docID int64) (*Generation, error) {
	var id int64
	if err := s.db.QueryRow(`INSERT INTO generations(doc_id,status) VALUES(?1,'queued') RETURNING id`, docID).Scan(&id); err != nil {
		return nil, fmt.Errorf("nday: create generation: %w", err)
	}
	return s.GetGeneration(id)
}

// GetGeneration returns one attempt.
func (s *Store) GetGeneration(id int64) (*Generation, error) {
	g := &Generation{}
	var pocID, nucleiPocID sql.NullInt64
	var finished sql.NullTime
	err := s.db.QueryRow(`SELECT id,doc_id,status,missing,reason,COALESCE(poc_id,0),COALESCE(nuclei_poc_id,0),
COALESCE(error,''),created_at,finished_at FROM generations WHERE id=?1`, id).Scan(
		&g.ID, &g.DocID, &g.Status, &g.Missing, &g.Reason, &pocID, &nucleiPocID, &g.Error, &g.CreatedAt, &finished)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("nday: generation not found")
	}
	if err != nil {
		return nil, err
	}
	if pocID.Valid && pocID.Int64 > 0 {
		v := pocID.Int64
		g.PocID = &v
	}
	if nucleiPocID.Valid && nucleiPocID.Int64 > 0 {
		v := nucleiPocID.Int64
		g.NucleiPocID = &v
	}
	if finished.Valid {
		v := finished.Time
		g.FinishedAt = &v
	}
	return g, nil
}

// UpdateGeneration writes progress/terminal state.
func (s *Store) UpdateGeneration(id int64, status, missing, reason, errText string, pocID, nucleiPocID *int64) error {
	if missing == "" {
		missing = "[]"
	}
	var poc, nucleiPoc any
	if pocID != nil && *pocID > 0 {
		poc = *pocID
	}
	if nucleiPocID != nil && *nucleiPocID > 0 {
		nucleiPoc = *nucleiPocID
	}
	_, err := s.db.Exec(`UPDATE generations SET status=?2,missing=?3,reason=?4,error=?5,poc_id=?6,
nuclei_poc_id=?7,
finished_at=CASE WHEN ?2 IN ('eligible','ineligible','invalid','failed') THEN CURRENT_TIMESTAMP ELSE finished_at END
WHERE id=?1`, id, status, missing, reason, errText, poc, nucleiPoc)
	if err != nil {
		return fmt.Errorf("nday: update generation: %w", err)
	}
	return nil
}
