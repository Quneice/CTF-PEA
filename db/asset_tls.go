package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
)

// TLSCertInput is one certificate observation.
type TLSCertInput struct {
	CompanyID int64
	SHA256    string
	Subject   string
	Issuer    string
	Serial    string
	SAN       []string
	NotBefore string
	NotAfter  string
	Raw       map[string]any
}

// UpsertTLSCertificate stores a certificate by (company, sha256), updating
// last_seen on re-observation.
func (s *AssetStore) UpsertTLSCertificate(in TLSCertInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.SHA256 == "" {
		return 0, fmt.Errorf("certificate sha256 is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	id, _, err := upsertTLSCertificateTx(tx, in)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func upsertTLSCertificateTx(tx *sql.Tx, in TLSCertInput) (int64, bool, error) {
	company := any(nil)
	if in.CompanyID > 0 {
		company = in.CompanyID
	}
	var id int64
	err := tx.QueryRow(`
SELECT id FROM asset_tls_certificates
WHERE COALESCE(company_id,0)=?1 AND sha256=?2
LIMIT 1`, in.CompanyID, in.SHA256).Scan(&id)
	if err == nil {
		if _, err := tx.Exec(`UPDATE asset_tls_certificates SET last_seen=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?1`, id); err != nil {
			return 0, false, err
		}
		return id, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}
	san, _ := json.Marshal(in.SAN)
	if err := tx.QueryRow(`
INSERT INTO asset_tls_certificates(company_id, sha256, subject, issuer, serial, san,
    not_before, not_after, raw)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
RETURNING id`,
		company, in.SHA256, in.Subject, in.Issuer, in.Serial, string(san),
		nilIfEmpty(in.NotBefore), nilIfEmpty(in.NotAfter), marshalObject(in.Raw),
	).Scan(&id); err != nil {
		return 0, false, fmt.Errorf("insert tls certificate %s: %w", in.SHA256, err)
	}
	return id, true, nil
}
