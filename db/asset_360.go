package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// ErrAssetNotFound marks a missing root asset in 360/status reads.
var ErrAssetNotFound = errors.New("asset not found")

// AssetDetails holds the typed detail row that matches an asset's detail_kind.
// Legacy rows may have no detail row until the backfill/dual-write has run, so
// every member is optional.
type AssetDetails struct {
	RootDomain map[string]any `json:"root_domain,omitempty"`
	Subdomain  map[string]any `json:"subdomain,omitempty"`
	IP         map[string]any `json:"ip,omitempty"`
	Service    map[string]any `json:"service,omitempty"`
	WebPage    map[string]any `json:"web_page,omitempty"`
	API        map[string]any `json:"api,omitempty"`
	App        map[string]any `json:"app,omitempty"`
}

// AssetStatus is the current online/activity state of one asset.
type AssetStatus struct {
	AssetID             int64          `json:"asset_id"`
	OnlineStatus        string         `json:"online_status"`
	ActivityLevel       string         `json:"activity_level"`
	ActivityScore       float64        `json:"activity_score"`
	ActivityWindowDays  int            `json:"activity_window_days"`
	CheckMethod         string         `json:"check_method,omitempty"`
	ResponseTimeMS      int            `json:"response_time_ms"`
	ConsecutiveFailures int            `json:"consecutive_failures"`
	LastOnlineAt        string         `json:"last_online_at,omitempty"`
	LastOfflineAt       string         `json:"last_offline_at,omitempty"`
	LastCheckedAt       string         `json:"last_checked_at,omitempty"`
	Detail              map[string]any `json:"detail,omitempty"`
	CreatedAt           string         `json:"created_at,omitempty"`
	UpdatedAt           string         `json:"updated_at,omitempty"`
}

// AssetCategory is one business/asset classification.
type AssetCategory struct {
	ID           int64  `json:"id"`
	CompanyID    *int64 `json:"company_id,omitempty"`
	ParentID     *int64 `json:"parent_id,omitempty"`
	Code         string `json:"code"`
	Name         string `json:"name"`
	CategoryType string `json:"category_type"`
	Description  string `json:"description,omitempty"`
	SortOrder    int    `json:"sort_order"`
	Enabled      bool   `json:"enabled"`
	CreatedAt    string `json:"created_at,omitempty"`
	UpdatedAt    string `json:"updated_at,omitempty"`
}

// AssetDNSRecord is one current DNS observation.
type AssetDNSRecord struct {
	ID                int64  `json:"id"`
	AssetID           int64  `json:"asset_id"`
	RecordType        string `json:"record_type"`
	Value             string `json:"value"`
	Priority          int    `json:"priority"`
	TTL               int    `json:"ttl"`
	ResolvedIPAssetID *int64 `json:"resolved_ip_asset_id,omitempty"`
	Source            string `json:"source,omitempty"`
	IsCurrent         bool   `json:"is_current"`
	FirstSeen         string `json:"first_seen,omitempty"`
	LastSeen          string `json:"last_seen,omitempty"`
}

// AssetTLSCertificate is one certificate served by an asset.
type AssetTLSCertificate struct {
	ID        int64          `json:"id"`
	CompanyID *int64         `json:"company_id,omitempty"`
	SHA256    string         `json:"sha256"`
	Subject   string         `json:"subject"`
	Issuer    string         `json:"issuer"`
	Serial    string         `json:"serial,omitempty"`
	SAN       []string       `json:"san,omitempty"`
	NotBefore string         `json:"not_before,omitempty"`
	NotAfter  string         `json:"not_after,omitempty"`
	Raw       map[string]any `json:"raw,omitempty"`
	FirstSeen string         `json:"first_seen,omitempty"`
	LastSeen  string         `json:"last_seen,omitempty"`
}

// AssetAccessPath is one cross-boundary or lateral access path.
type AssetAccessPath struct {
	ID                    int64          `json:"id"`
	CompanyID             *int64         `json:"company_id,omitempty"`
	TaskID                int64          `json:"task_id"`
	ParentPathID          *int64         `json:"parent_path_id,omitempty"`
	Name                  string         `json:"name"`
	PathType              string         `json:"path_type"`
	Direction             string         `json:"direction"`
	EntryAssetID          *int64         `json:"entry_asset_id,omitempty"`
	EntryZoneID           int64          `json:"entry_zone_id"`
	TargetAssetID         *int64         `json:"target_asset_id,omitempty"`
	TargetZoneID          int64          `json:"target_zone_id"`
	SourceNetworkPosition string         `json:"source_network_position"`
	TargetNetworkPosition string         `json:"target_network_position"`
	Status                string         `json:"status"`
	Availability          string         `json:"availability"`
	LastVerifiedAt        string         `json:"last_verified_at,omitempty"`
	LastSuccessAt         string         `json:"last_success_at,omitempty"`
	LastFailureAt         string         `json:"last_failure_at,omitempty"`
	FailureReason         string         `json:"failure_reason,omitempty"`
	SuccessCount          int            `json:"success_count"`
	FailureCount          int            `json:"failure_count"`
	CredentialID          *int64         `json:"credential_id,omitempty"`
	VulnerabilityID       *int64         `json:"vulnerability_id,omitempty"`
	PivotID               *int64         `json:"pivot_id,omitempty"`
	FirstUsedAt           string         `json:"first_used_at,omitempty"`
	LastUsedAt            string         `json:"last_used_at,omitempty"`
	Evidence              map[string]any `json:"evidence,omitempty"`
	Notes                 string         `json:"notes,omitempty"`
	CreatedAt             string         `json:"created_at,omitempty"`
	UpdatedAt             string         `json:"updated_at,omitempty"`
}

// AssetPrivilege is one obtained privilege.
type AssetPrivilege struct {
	ID                      int64          `json:"id"`
	CompanyID               *int64         `json:"company_id,omitempty"`
	TaskID                  int64          `json:"task_id"`
	CredentialID            *int64         `json:"credential_id,omitempty"`
	AssetID                 *int64         `json:"asset_id,omitempty"`
	TargetScope             string         `json:"target_scope"`
	DomainName              string         `json:"domain_name,omitempty"`
	Account                 string         `json:"account"`
	PrivilegeLevel          string         `json:"privilege_level"`
	AccessMethod            string         `json:"access_method,omitempty"`
	ObtainedViaFindingID    *int64         `json:"obtained_via_finding_id,omitempty"`
	ObtainedViaAccessPathID *int64         `json:"obtained_via_access_path_id,omitempty"`
	Status                  string         `json:"status"`
	ObtainedAt              string         `json:"obtained_at,omitempty"`
	LastVerifiedAt          string         `json:"last_verified_at,omitempty"`
	ExpiresAt               string         `json:"expires_at,omitempty"`
	Evidence                map[string]any `json:"evidence,omitempty"`
	Notes                   string         `json:"notes,omitempty"`
	CreatedAt               string         `json:"created_at,omitempty"`
	UpdatedAt               string         `json:"updated_at,omitempty"`
}

// AssetFoothold is one persistence/session foothold.
type AssetFoothold struct {
	ID            int64          `json:"id"`
	CompanyID     *int64         `json:"company_id,omitempty"`
	TaskID        int64          `json:"task_id"`
	PrivilegeID   *int64         `json:"privilege_id,omitempty"`
	AssetID       *int64         `json:"asset_id,omitempty"`
	Mechanism     string         `json:"mechanism"`
	Name          string         `json:"name,omitempty"`
	Location      string         `json:"location,omitempty"`
	PayloadRef    string         `json:"payload_ref,omitempty"`
	PayloadSHA256 string         `json:"payload_sha256,omitempty"`
	Details       map[string]any `json:"details,omitempty"`
	Status        string         `json:"status"`
	InstalledAt   string         `json:"installed_at,omitempty"`
	LastCheckinAt string         `json:"last_checkin_at,omitempty"`
	RemovedAt     string         `json:"removed_at,omitempty"`
	CleanupSteps  string         `json:"cleanup_steps,omitempty"`
	Evidence      map[string]any `json:"evidence,omitempty"`
	Notes         string         `json:"notes,omitempty"`
	CreatedAt     string         `json:"created_at,omitempty"`
	UpdatedAt     string         `json:"updated_at,omitempty"`
}

// AssetIntelItem is one structured intelligence item tied to an asset.
type AssetIntelItem struct {
	ID              int64          `json:"id"`
	CompanyID       *int64         `json:"company_id,omitempty"`
	TaskID          *int64         `json:"task_id,omitempty"`
	IntelType       string         `json:"intel_type"`
	Title           string         `json:"title"`
	Value           string         `json:"value"`
	NormalizedValue string         `json:"normalized_value,omitempty"`
	Attributes      map[string]any `json:"attributes,omitempty"`
	Source          string         `json:"source,omitempty"`
	SourceURL       string         `json:"source_url,omitempty"`
	Confidence      float64        `json:"confidence"`
	Sensitivity     string         `json:"sensitivity"`
	RelatedAssetID  *int64         `json:"related_asset_id,omitempty"`
	Status          string         `json:"status"`
	CollectedAt     string         `json:"collected_at,omitempty"`
	Sources         []string       `json:"sources,omitempty"`
	CreatedAt       string         `json:"created_at,omitempty"`
	UpdatedAt       string         `json:"updated_at,omitempty"`
}

// AssetAttackStep is one entry in the engagement attack timeline.
type AssetAttackStep struct {
	ID            int64          `json:"id"`
	CompanyID     *int64         `json:"company_id,omitempty"`
	TaskID        int64          `json:"task_id"`
	StepNo        int            `json:"step_no"`
	StepType      string         `json:"step_type"`
	Title         string         `json:"title"`
	Description   string         `json:"description,omitempty"`
	SourceAssetID *int64         `json:"source_asset_id,omitempty"`
	TargetAssetID *int64         `json:"target_asset_id,omitempty"`
	FindingID     *int64         `json:"finding_id,omitempty"`
	AccessPathID  *int64         `json:"access_path_id,omitempty"`
	CredentialID  *int64         `json:"credential_id,omitempty"`
	PrivilegeID   *int64         `json:"privilege_id,omitempty"`
	FootholdID    *int64         `json:"foothold_id,omitempty"`
	OccurredAt    string         `json:"occurred_at,omitempty"`
	Evidence      map[string]any `json:"evidence,omitempty"`
	CreatedAt     string         `json:"created_at,omitempty"`
}

// AssetRelation is one typed edge between two assets.
type AssetRelation struct {
	ID           int64          `json:"id"`
	CompanyID    *int64         `json:"company_id,omitempty"`
	SrcAssetID   int64          `json:"src_asset_id"`
	DstAssetID   int64          `json:"dst_asset_id"`
	RelationType string         `json:"relation_type"`
	Confidence   float64        `json:"confidence"`
	Source       string         `json:"source,omitempty"`
	Metadata     map[string]any `json:"metadata,omitempty"`
	IsCurrent    bool           `json:"is_current"`
	FirstSeen    string         `json:"first_seen,omitempty"`
	LastSeen     string         `json:"last_seen,omitempty"`
	CreatedAt    string         `json:"created_at,omitempty"`
	UpdatedAt    string         `json:"updated_at,omitempty"`
}

// Asset360 is the full read model for one asset.
type Asset360 struct {
	Asset       *Asset                `json:"asset"`
	Details     AssetDetails          `json:"details"`
	Status      *AssetStatus          `json:"status,omitempty"`
	Categories  []AssetCategory       `json:"categories"`
	DNS         []AssetDNSRecord      `json:"dns"`
	TLS         []AssetTLSCertificate `json:"tls"`
	AccessPaths []AssetAccessPath     `json:"access_paths"`
	Privileges  []AssetPrivilege      `json:"privileges"`
	Footholds   []AssetFoothold       `json:"footholds"`
	Intel       []AssetIntelItem      `json:"intel"`
	AttackSteps []AssetAttackStep     `json:"attack_steps"`
	Relations   []AssetRelation       `json:"relations"`
}

// GetAsset360 assembles the asset root, its typed detail, and every ops table
// row that references the asset.
func (s *AssetStore) GetAsset360(id int64) (*Asset360, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if id <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	assets, err := s.GetByIDs([]int64{id})
	if err != nil {
		return nil, err
	}
	if len(assets) == 0 {
		return nil, fmt.Errorf("%w: %d", ErrAssetNotFound, id)
	}
	a := assets[0]
	out := &Asset360{
		Asset:       a,
		Categories:  []AssetCategory{},
		DNS:         []AssetDNSRecord{},
		TLS:         []AssetTLSCertificate{},
		AccessPaths: []AssetAccessPath{},
		Privileges:  []AssetPrivilege{},
		Footholds:   []AssetFoothold{},
		Intel:       []AssetIntelItem{},
		AttackSteps: []AssetAttackStep{},
		Relations:   []AssetRelation{},
	}
	kind := a.DetailKind
	if kind == "" {
		kind = detailKindFor(a)
	}
	if table := assetDetailTable(kind); table != "" {
		detail, err := s.loadAssetDetail(table, id)
		if err != nil {
			return nil, err
		}
		switch kind {
		case "root_domain":
			out.Details.RootDomain = detail
		case "subdomain":
			out.Details.Subdomain = detail
		case "ip":
			out.Details.IP = detail
		case "service":
			out.Details.Service = detail
		case "web_page":
			out.Details.WebPage = detail
		case "api":
			out.Details.API = detail
		case "app":
			out.Details.App = detail
		}
	}
	if out.Status, err = s.loadAssetStatus(id); err != nil {
		return nil, err
	}
	if out.Categories, err = s.loadAssetCategories(id); err != nil {
		return nil, err
	}
	if out.DNS, err = s.loadAssetDNS(id); err != nil {
		return nil, err
	}
	if out.TLS, err = s.loadAssetTLS(id); err != nil {
		return nil, err
	}
	if out.AccessPaths, err = s.loadAssetAccessPaths(id); err != nil {
		return nil, err
	}
	if out.Privileges, err = s.loadAssetPrivileges(id); err != nil {
		return nil, err
	}
	if out.Footholds, err = s.loadAssetFootholds(id); err != nil {
		return nil, err
	}
	if out.Intel, err = s.loadAssetIntel(id); err != nil {
		return nil, err
	}
	if out.AttackSteps, err = s.loadAssetAttackSteps(id); err != nil {
		return nil, err
	}
	if out.Relations, err = s.loadAssetRelations(id); err != nil {
		return nil, err
	}
	return out, nil
}

// GetAssetStatus returns the current status row for one asset, or nil when the
// asset has never been observed.
func (s *AssetStore) GetAssetStatus(assetID int64) (*AssetStatus, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	return s.loadAssetStatus(assetID)
}

// ListAssetCategoriesForAsset returns the categories linked to one asset.
func (s *AssetStore) ListAssetCategoriesForAsset(assetID int64) ([]AssetCategory, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	return s.loadAssetCategories(assetID)
}

// ListAssetDNS returns the current DNS records owned by one asset.
func (s *AssetStore) ListAssetDNS(assetID int64) ([]AssetDNSRecord, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	return s.loadAssetDNS(assetID)
}

// ListAssetTLS returns certificates linked to one asset.
func (s *AssetStore) ListAssetTLS(assetID int64) ([]AssetTLSCertificate, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("asset store unavailable")
	}
	if assetID <= 0 {
		return nil, fmt.Errorf("asset id is required")
	}
	return s.loadAssetTLS(assetID)
}

func assetDetailTable(kind string) string {
	switch kind {
	case "root_domain":
		return "asset_root_domains"
	case "subdomain":
		return "asset_subdomains"
	case "ip":
		return "asset_ips"
	case "service":
		return "asset_services"
	case "web_page":
		return "asset_web_pages"
	case "api":
		return "asset_apis"
	case "app":
		return "asset_apps"
	}
	return ""
}

// loadAssetDetail reads a detail row into a column-name map. The table name is
// always one of the constants above, never caller input.
func (s *AssetStore) loadAssetDetail(table string, id int64) (map[string]any, error) {
	rows, err := s.db.Query("SELECT * FROM "+table+" WHERE asset_id = ?1", id)
	if err != nil {
		return nil, fmt.Errorf("load %s: %w", table, err)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return nil, err
		}
		return nil, nil
	}
	raw := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range raw {
		ptrs[i] = &raw[i]
	}
	if err := rows.Scan(ptrs...); err != nil {
		return nil, err
	}
	out := make(map[string]any, len(cols))
	for i, col := range cols {
		out[col] = normalizeDBValue(raw[i])
	}
	return out, rows.Err()
}

func normalizeDBValue(v any) any {
	if b, ok := v.([]byte); ok {
		return string(b)
	}
	return v
}

func (s *AssetStore) loadAssetStatus(id int64) (*AssetStatus, error) {
	var st AssetStatus
	var lastOnline, lastOffline, lastChecked sql.NullString
	var detail string
	err := s.db.QueryRow(`
SELECT online_status, activity_level, activity_score, activity_window_days,
       check_method, response_time_ms, consecutive_failures,
       last_online_at, last_offline_at, last_checked_at, detail,
       created_at, updated_at
FROM asset_status WHERE asset_id = ?1`, id).Scan(
		&st.OnlineStatus, &st.ActivityLevel, &st.ActivityScore, &st.ActivityWindowDays,
		&st.CheckMethod, &st.ResponseTimeMS, &st.ConsecutiveFailures,
		&lastOnline, &lastOffline, &lastChecked, &detail,
		&st.CreatedAt, &st.UpdatedAt,
	)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load asset status: %w", err)
	}
	st.AssetID = id
	st.LastOnlineAt = lastOnline.String
	st.LastOfflineAt = lastOffline.String
	st.LastCheckedAt = lastChecked.String
	st.Detail = decodeJSONMap(detail)
	return &st, nil
}

func (s *AssetStore) loadAssetCategories(id int64) ([]AssetCategory, error) {
	rows, err := s.db.Query(`
SELECT c.id, c.company_id, c.parent_id, c.code, c.name, c.category_type,
       c.description, c.sort_order, c.enabled, c.created_at, c.updated_at
FROM asset_categories c
JOIN asset_category_links l ON l.category_id = c.id
WHERE l.asset_id = ?1
ORDER BY c.sort_order, c.id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetCategory{}
	for rows.Next() {
		var c AssetCategory
		var company, parent sql.NullInt64
		var enabled int
		if err := rows.Scan(&c.ID, &company, &parent, &c.Code, &c.Name, &c.CategoryType,
			&c.Description, &c.SortOrder, &enabled, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		c.CompanyID = nullInt64Ptr(company)
		c.ParentID = nullInt64Ptr(parent)
		c.Enabled = enabled != 0
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetDNS(id int64) ([]AssetDNSRecord, error) {
	rows, err := s.db.Query(`
SELECT id, asset_id, record_type, value, priority, ttl, resolved_ip_asset_id,
       source, is_current, first_seen, last_seen
FROM asset_dns_records
WHERE asset_id = ?1 AND is_current = 1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetDNSRecord{}
	for rows.Next() {
		var r AssetDNSRecord
		var resolved sql.NullInt64
		var current int
		if err := rows.Scan(&r.ID, &r.AssetID, &r.RecordType, &r.Value, &r.Priority,
			&r.TTL, &resolved, &r.Source, &current, &r.FirstSeen, &r.LastSeen); err != nil {
			return nil, err
		}
		r.ResolvedIPAssetID = nullInt64Ptr(resolved)
		r.IsCurrent = current != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetTLS(id int64) ([]AssetTLSCertificate, error) {
	rows, err := s.db.Query(`
SELECT c.id, c.company_id, c.sha256, c.subject, c.issuer, c.serial, c.san,
       c.not_before, c.not_after, c.raw, c.first_seen, c.last_seen
FROM asset_tls_certificates c
JOIN asset_tls_links l ON l.cert_id = c.id
WHERE l.asset_id = ?1
ORDER BY c.id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetTLSCertificate{}
	for rows.Next() {
		var c AssetTLSCertificate
		var company sql.NullInt64
		var notBefore, notAfter sql.NullString
		var san, raw string
		if err := rows.Scan(&c.ID, &company, &c.SHA256, &c.Subject, &c.Issuer,
			&c.Serial, &san, &notBefore, &notAfter, &raw, &c.FirstSeen, &c.LastSeen); err != nil {
			return nil, err
		}
		c.CompanyID = nullInt64Ptr(company)
		c.SAN = decodeJSONStrings(san)
		c.NotBefore = notBefore.String
		c.NotAfter = notAfter.String
		c.Raw = decodeJSONMap(raw)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetAccessPaths(id int64) ([]AssetAccessPath, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, task_id, parent_path_id, name, path_type, direction,
       entry_asset_id, entry_zone_id, target_asset_id, target_zone_id,
       source_network_position, target_network_position, status, availability,
       last_verified_at, last_success_at, last_failure_at, failure_reason,
       success_count, failure_count, credential_id, vulnerability_id, pivot_id,
       first_used_at, last_used_at, evidence, notes, created_at, updated_at
FROM asset_access_paths
WHERE entry_asset_id = ?1 OR target_asset_id = ?1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetAccessPath{}
	for rows.Next() {
		var p AssetAccessPath
		var company, parent, entry, target, credential, vulnerability, pivot sql.NullInt64
		var lastVerified, lastSuccess, lastFailure, firstUsed, lastUsed sql.NullString
		var evidence string
		if err := rows.Scan(&p.ID, &company, &p.TaskID, &parent, &p.Name, &p.PathType,
			&p.Direction, &entry, &p.EntryZoneID, &target, &p.TargetZoneID,
			&p.SourceNetworkPosition, &p.TargetNetworkPosition, &p.Status, &p.Availability,
			&lastVerified, &lastSuccess, &lastFailure, &p.FailureReason,
			&p.SuccessCount, &p.FailureCount, &credential, &vulnerability, &pivot,
			&firstUsed, &lastUsed, &evidence, &p.Notes, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.CompanyID = nullInt64Ptr(company)
		p.ParentPathID = nullInt64Ptr(parent)
		p.EntryAssetID = nullInt64Ptr(entry)
		p.TargetAssetID = nullInt64Ptr(target)
		p.CredentialID = nullInt64Ptr(credential)
		p.VulnerabilityID = nullInt64Ptr(vulnerability)
		p.PivotID = nullInt64Ptr(pivot)
		p.LastVerifiedAt = lastVerified.String
		p.LastSuccessAt = lastSuccess.String
		p.LastFailureAt = lastFailure.String
		p.FirstUsedAt = firstUsed.String
		p.LastUsedAt = lastUsed.String
		p.Evidence = decodeJSONMap(evidence)
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetPrivileges(id int64) ([]AssetPrivilege, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, task_id, credential_id, asset_id, target_scope, domain_name,
       account, privilege_level, access_method, obtained_via_finding_id,
       obtained_via_access_path_id, status, obtained_at, last_verified_at,
       expires_at, evidence, notes, created_at, updated_at
FROM asset_privileges
WHERE asset_id = ?1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetPrivilege{}
	for rows.Next() {
		var p AssetPrivilege
		var company, credential, asset, finding, path sql.NullInt64
		var lastVerified, expires sql.NullString
		var evidence string
		if err := rows.Scan(&p.ID, &company, &p.TaskID, &credential, &asset, &p.TargetScope,
			&p.DomainName, &p.Account, &p.PrivilegeLevel, &p.AccessMethod, &finding,
			&path, &p.Status, &p.ObtainedAt, &lastVerified, &expires, &evidence,
			&p.Notes, &p.CreatedAt, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.CompanyID = nullInt64Ptr(company)
		p.CredentialID = nullInt64Ptr(credential)
		p.AssetID = nullInt64Ptr(asset)
		p.ObtainedViaFindingID = nullInt64Ptr(finding)
		p.ObtainedViaAccessPathID = nullInt64Ptr(path)
		p.LastVerifiedAt = lastVerified.String
		p.ExpiresAt = expires.String
		p.Evidence = decodeJSONMap(evidence)
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetFootholds(id int64) ([]AssetFoothold, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, task_id, privilege_id, asset_id, mechanism, name, location,
       payload_ref, payload_sha256, details, status, installed_at, last_checkin_at,
       removed_at, cleanup_steps, evidence, notes, created_at, updated_at
FROM asset_footholds
WHERE asset_id = ?1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetFoothold{}
	for rows.Next() {
		var f AssetFoothold
		var company, privilege, asset sql.NullInt64
		var installed, checkin, removed sql.NullString
		var details, evidence string
		if err := rows.Scan(&f.ID, &company, &f.TaskID, &privilege, &asset, &f.Mechanism,
			&f.Name, &f.Location, &f.PayloadRef, &f.PayloadSHA256, &details, &f.Status,
			&installed, &checkin, &removed, &f.CleanupSteps, &evidence, &f.Notes,
			&f.CreatedAt, &f.UpdatedAt); err != nil {
			return nil, err
		}
		f.CompanyID = nullInt64Ptr(company)
		f.PrivilegeID = nullInt64Ptr(privilege)
		f.AssetID = nullInt64Ptr(asset)
		f.Details = decodeJSONMap(details)
		f.InstalledAt = installed.String
		f.LastCheckinAt = checkin.String
		f.RemovedAt = removed.String
		f.Evidence = decodeJSONMap(evidence)
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetIntel(id int64) ([]AssetIntelItem, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, task_id, intel_type, title, value, normalized_value,
       attributes, source, source_url, confidence, sensitivity, related_asset_id,
       status, collected_at, sources, created_at, updated_at
FROM asset_intel_items
WHERE related_asset_id = ?1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetIntelItem{}
	for rows.Next() {
		var it AssetIntelItem
		var company, task, related sql.NullInt64
		var collected sql.NullString
		var attributes, sources string
		if err := rows.Scan(&it.ID, &company, &task, &it.IntelType, &it.Title, &it.Value,
			&it.NormalizedValue, &attributes, &it.Source, &it.SourceURL, &it.Confidence,
			&it.Sensitivity, &related, &it.Status, &collected, &sources,
			&it.CreatedAt, &it.UpdatedAt); err != nil {
			return nil, err
		}
		it.CompanyID = nullInt64Ptr(company)
		it.TaskID = nullInt64Ptr(task)
		it.RelatedAssetID = nullInt64Ptr(related)
		it.Attributes = decodeJSONMap(attributes)
		it.CollectedAt = collected.String
		it.Sources = decodeJSONStrings(sources)
		out = append(out, it)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetAttackSteps(id int64) ([]AssetAttackStep, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, task_id, step_no, step_type, title, description,
       source_asset_id, target_asset_id, finding_id, access_path_id, credential_id,
       privilege_id, foothold_id, occurred_at, evidence, created_at
FROM asset_attack_steps
WHERE source_asset_id = ?1 OR target_asset_id = ?1
ORDER BY step_no, id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetAttackStep{}
	for rows.Next() {
		var st AssetAttackStep
		var company, source, target, finding, path, credential, privilege, foothold sql.NullInt64
		var evidence string
		if err := rows.Scan(&st.ID, &company, &st.TaskID, &st.StepNo, &st.StepType,
			&st.Title, &st.Description, &source, &target, &finding, &path,
			&credential, &privilege, &foothold, &st.OccurredAt, &evidence,
			&st.CreatedAt); err != nil {
			return nil, err
		}
		st.CompanyID = nullInt64Ptr(company)
		st.SourceAssetID = nullInt64Ptr(source)
		st.TargetAssetID = nullInt64Ptr(target)
		st.FindingID = nullInt64Ptr(finding)
		st.AccessPathID = nullInt64Ptr(path)
		st.CredentialID = nullInt64Ptr(credential)
		st.PrivilegeID = nullInt64Ptr(privilege)
		st.FootholdID = nullInt64Ptr(foothold)
		st.Evidence = decodeJSONMap(evidence)
		out = append(out, st)
	}
	return out, rows.Err()
}

func (s *AssetStore) loadAssetRelations(id int64) ([]AssetRelation, error) {
	rows, err := s.db.Query(`
SELECT id, company_id, src_asset_id, dst_asset_id, relation_type, confidence,
       source, metadata, is_current, first_seen, last_seen, created_at, updated_at
FROM asset_relations
WHERE (src_asset_id = ?1 OR dst_asset_id = ?1) AND is_current = 1
ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetRelation{}
	for rows.Next() {
		var r AssetRelation
		var company sql.NullInt64
		var current int
		var metadata string
		if err := rows.Scan(&r.ID, &company, &r.SrcAssetID, &r.DstAssetID,
			&r.RelationType, &r.Confidence, &r.Source, &metadata, &current,
			&r.FirstSeen, &r.LastSeen, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		r.CompanyID = nullInt64Ptr(company)
		r.Metadata = decodeJSONMap(metadata)
		r.IsCurrent = current != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

func nullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	n := v.Int64
	return &n
}

func decodeJSONMap(raw string) map[string]any {
	if raw == "" {
		return nil
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}

func decodeJSONStrings(raw string) []string {
	if raw == "" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}
