package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"sort"
	"strings"
)

// =====================================================================
// 统一资产表
// =====================================================================

// Asset is a row in the assets table.
type Asset struct {
	ID         int64   `json:"id"`
	Type       string  `json:"type"`
	CompanyID  *int64  `json:"company_id,omitempty"`
	TaskIDs    []int64 `json:"task_ids"`
	Domain     string  `json:"domain,omitempty"`
	RootDomain string  `json:"root_domain,omitempty"`
	IP         string  `json:"ip,omitempty"`
	CSegment   string  `json:"c_segment,omitempty"`
	Port       *int    `json:"port,omitempty"`
	ICP        string  `json:"icp,omitempty"`
	// ip fields
	BoundDomains []string         `json:"bound_domains,omitempty"`
	OpenPorts    []map[string]any `json:"open_ports,omitempty"`
	// subdomain fields
	RecordType  string   `json:"record_type,omitempty"`
	RecordValue []string `json:"record_value,omitempty"`
	// app fields
	BundleID       string `json:"bundle_id,omitempty"`
	AppName        string `json:"app_name,omitempty"`
	Category       string `json:"category,omitempty"`
	AppDescription string `json:"app_description,omitempty"`
	AppICP         string `json:"app_icp,omitempty"`
	// service fields
	URL           string           `json:"url,omitempty"`
	ServiceType   string           `json:"service_type,omitempty"`
	ServiceName   string           `json:"service_name,omitempty"`
	FaviconMMH3   string           `json:"favicon_mmh3,omitempty"`
	StatusCode    *int             `json:"status_code,omitempty"`
	ContentLength *int64           `json:"content_length,omitempty"`
	PageTitle     string           `json:"page_title,omitempty"`
	Technologies  []string         `json:"technologies,omitempty"`
	Auth          []map[string]any `json:"auth,omitempty"`
	// endpoint fields
	Method string           `json:"method,omitempty"`
	Params []map[string]any `json:"params,omitempty"`
	// meta
	Extra             map[string]any `json:"extra,omitempty"`
	LastSeen          string         `json:"last_seen"`
	TaskSource        string         `json:"task_source,omitempty"`
	TaskSourceSummary string         `json:"task_source_summary,omitempty"`
	TaskSourceNodeID  *int64         `json:"task_source_node_id,omitempty"`
	// enrichment / import provenance(见 2026-12-03 资产增强设计)
	OS             *string        `json:"os,omitempty"`
	Country        string         `json:"country,omitempty"`
	City           string         `json:"city,omitempty"`
	ASN            string         `json:"asn,omitempty"`
	Org            string         `json:"org,omitempty"`
	Banner         *string        `json:"banner,omitempty"`
	Note           string         `json:"note,omitempty"`
	Tags           []string       `json:"tags,omitempty"`
	Importance     string         `json:"importance,omitempty"`
	AssetStatus    string         `json:"asset_status,omitempty"`
	SourceType     string         `json:"source_type,omitempty"`
	SourceDetail   map[string]any `json:"source_detail,omitempty"`
	BatchID        string         `json:"batch_id,omitempty"`
	CreatedByBatch string         `json:"created_by_batch,omitempty"`
	// 资产模型 v2 热查询投影(明细表为准,投影供列表/DSL/AI 快速筛选):
	DetailKind        string  `json:"detail_kind,omitempty"`
	OnlineStatus      string  `json:"online_status,omitempty"`
	ActivityLevel     string  `json:"activity_level,omitempty"`
	ActivityScore     float64 `json:"activity_score,omitempty"`
	PrimaryCategoryID int64   `json:"primary_category_id,omitempty"`
	NetworkPosition   string  `json:"network_position,omitempty"`
	PrivilegeCount    int     `json:"privilege_count,omitempty"`
	FootholdCount     int     `json:"foothold_count,omitempty"`
	AccessPathCount   int     `json:"access_path_count,omitempty"`
	// 内网资产模型关联(见 2026-12-09 阶段智能体/内网资产设计):
	SegmentID    *int64 `json:"segment_id,omitempty"`
	SegmentLabel string `json:"segment_label,omitempty"`
	SegmentLayer string `json:"segment_layer,omitempty"`
	ViaPivotID   *int64 `json:"via_pivot_id,omitempty"`
	PivotKind    string `json:"pivot_kind,omitempty"`
	PivotStatus  string `json:"pivot_status,omitempty"`
}

// AuthItem is one entry in the auth array.
type AuthItem struct {
	Type        string `json:"type,omitempty"`
	Username    string `json:"username,omitempty"`
	Password    string `json:"password,omitempty"`
	Token       string `json:"token,omitempty"`
	Description string `json:"description,omitempty"`
}

// ParamItem is one entry in the params array.
type ParamItem struct {
	Location string `json:"location"`
	Name     string `json:"name"`
	Value    string `json:"value,omitempty"`
	Type     string `json:"type,omitempty"`
}

// PortService is one entry in open_ports: {"port":22,"service":"ssh"}.
type PortService struct {
	Port    int    `json:"port"`
	Service string `json:"service,omitempty"`
}

// AssetStore operates on the assets table.
type AssetStore struct {
	db      *DB
	company *CompanyStore
	tx      *sql.Tx
}

// Assets returns the asset store.
func (d *DB) Assets() *AssetStore {
	return &AssetStore{db: d, company: d.Companies()}
}

// Companies returns the company store associated with this asset store.
func (s *AssetStore) Companies() *CompanyStore { return s.company }

// withCompanyScopeMutation serializes scope resolution and every asset write
// that consumes its result in one transaction. Nested asset side effects reuse
// the same transaction through the scoped store.
func (s *AssetStore) withCompanyScopeMutation(fn func(*AssetStore) (int64, error)) (int64, error) {
	if s.tx != nil {
		return fn(s)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := lockCompanyScopeMutation(tx); err != nil {
		return 0, err
	}
	scoped := &AssetStore{db: s.db, company: s.company, tx: tx}
	id, err := fn(scoped)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return id, nil
}

func (s *AssetStore) resolveCompanyWithICP(rootDomain, ipStr, icp string) (*int64, error) {
	if s.tx != nil {
		return resolveCompanyWithICP(s.tx, rootDomain, ipStr, icp)
	}
	return s.company.ResolveCompanyWithICP(rootDomain, ipStr, icp)
}

// RunInTx 在单个事务里跑 fn(批量导入分块写用):每块一次提交,取代逐写
// 独立事务,10 万级导入才不至于被逐条 fsync 拖死。嵌套调用(fn 内再 upsert)
// 复用同一事务。
func (s *AssetStore) RunInTx(fn func(scoped *AssetStore) error) error {
	if s.tx != nil {
		return fn(s)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := lockCompanyScopeMutation(tx); err != nil {
		return err
	}
	scoped := &AssetStore{db: s.db, company: s.company, tx: tx}
	if err := fn(scoped); err != nil {
		return err
	}
	return tx.Commit()
}

// Analyze refreshes SQLite planner statistics after bulk asset writes. Cheap
// relative to an import and prevents the upsert/trigger queries from falling
// back to full table scans as the library grows.
func (s *AssetStore) Analyze() error {
	_, err := s.db.Exec("ANALYZE")
	return err
}

// RunInSavepoint makes one logical record's writes atomic inside an existing
// transaction. Import expands a record into root/subdomain/service/ip writes;
// if a later write fails, earlier ones must not survive as partial assets.
func (s *AssetStore) RunInSavepoint(fn func(scoped *AssetStore) error) error {
	if s.tx == nil {
		return s.RunInTx(fn)
	}
	const sp = "asset_store_savepoint"
	if _, err := s.tx.Exec("SAVEPOINT " + sp); err != nil {
		return err
	}
	if err := fn(s); err != nil {
		if _, rbErr := s.tx.Exec("ROLLBACK TO SAVEPOINT " + sp); rbErr != nil {
			return fmt.Errorf("%w (savepoint rollback: %v)", err, rbErr)
		}
		_, _ = s.tx.Exec("RELEASE SAVEPOINT " + sp)
		return err
	}
	if _, err := s.tx.Exec("RELEASE SAVEPOINT " + sp); err != nil {
		return err
	}
	return nil
}

// =====================================================================
// Helpers
// =====================================================================

// assetEnrichment 是各 Upsert*Req 共有的引擎增强/溯源字段集合(全部零值安全:
// 空串/nil 表示「本调用不提供」,upsert 时保留既有值——空值保留语义)。
type assetEnrichment struct {
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// enrichmentArgs 是绑定进 upsert SQL 的最终形态(Extra/SourceDetail 已 marshal)。
type enrichmentArgs struct {
	os, country, city, asn, org, banner any // 空串→NULL(COALESCE 语义)
	extraJSON, sourceType               string
	sourceDetailJSON, batchID           string
}

func newEnrichmentArgs(os, country, city, asn, org, banner string, extra map[string]any, sourceType string, sourceDetail map[string]any, batchKey string) enrichmentArgs {
	nul := func(v string) any {
		if v == "" {
			return nil
		}
		return v
	}
	marshal := func(m map[string]any, def string) string {
		if len(m) == 0 {
			return def
		}
		b, err := json.Marshal(m)
		if err != nil {
			return def
		}
		return string(b)
	}
	return enrichmentArgs{
		os: nul(os), country: nul(country), city: nul(city), asn: nul(asn), org: nul(org), banner: nul(banner),
		extraJSON:        marshal(extra, "{}"),
		sourceType:       sourceType,
		sourceDetailJSON: marshal(sourceDetail, "{}"),
		batchID:          batchKey,
	}
}

// values 返回按 INSERT 列序排列的 11 个绑定值(末位是 created_by_batch,
// 与 batch_id 同值——仅新插入行落戳,DO UPDATE 不含该列,更新不篡改)。
func (e enrichmentArgs) values() []any {
	return []any{e.os, e.country, e.city, e.asn, e.org, e.banner,
		e.extraJSON, e.sourceType, e.sourceDetailJSON, e.batchID, e.batchID}
}

// assetEnrichmentUpsertSet 是 DO UPDATE SET 的共有片段。语义(设计 §8):
//   - geo/asn/org/banner/os:COALESCE——新值非 NULL 覆盖(banner 为最新探测事实,
//     与 status_code 同口径;NULL 表示未提供,保留旧值);
//   - extra:真 JSON 对象合并(json_merge_objects,替代曾用的 `+ "`||`" + ` 文本拼接);
//   - source/batch:空值保留——任务/agent 调用不传来源字段时不抹掉引擎导入的溯源;
//   - created_by_batch 刻意不在 DO UPDATE 出现:仅 INSERT 路径写入,回滚依据不可被更新篡改。
const assetEnrichmentUpsertSet = `,
    os            = COALESCE(EXCLUDED.os, assets.os),
    country       = COALESCE(EXCLUDED.country, assets.country),
    city          = COALESCE(EXCLUDED.city, assets.city),
    asn           = COALESCE(EXCLUDED.asn, assets.asn),
    org           = COALESCE(EXCLUDED.org, assets.org),
    banner        = COALESCE(EXCLUDED.banner, assets.banner),
    source_type   = CASE WHEN EXCLUDED.source_type <> '' THEN EXCLUDED.source_type ELSE assets.source_type END,
    source_detail = CASE WHEN EXCLUDED.source_detail <> '{}' THEN EXCLUDED.source_detail ELSE assets.source_detail END,
    batch_id      = CASE WHEN EXCLUDED.batch_id <> '' THEN EXCLUDED.batch_id ELSE assets.batch_id END`

// resolveAttribution 决定一次 upsert 的公司归属:显式 CompanyID 直接生效
// (company_source='explicit',跳过范围规则解析,导入指定公司路径);nil 走
// 范围规则自动归属('scope')。参照 UpsertAppReq 的 explicit 先例。
func resolveAttribution(explicit *int64, auto func() (*int64, error)) (companyID *int64, source string, err error) {
	if explicit != nil {
		return explicit, "explicit", nil
	}
	companyID, err = auto()
	if err != nil {
		return nil, "", err
	}
	return companyID, "scope", nil
}

// bindCompany 把归属结果转为 SQL 绑定值(nil = 不归属,COALESCE 保留既有)。
func bindCompany(companyID *int64) any {
	if companyID == nil {
		return nil
	}
	return *companyID
}

// companyAttributionUpsertSet 是 DO UPDATE 的公司归属片段(显式导入语义):
//   - 既有 explicit 归属不可被夺走(另一次显式导入不得偷走他人资产);
//   - 本次显式导入接管 scope/无归属行(company_source 落 'explicit');
//   - 其余维持 COALESCE(空值保留既有)。
const companyAttributionUpsertSet = `,
    company_id = CASE
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN assets.company_id
        WHEN EXCLUDED.company_source = 'explicit' AND EXCLUDED.company_id IS NOT NULL THEN EXCLUDED.company_id
        ELSE COALESCE(EXCLUDED.company_id, assets.company_id)
    END,
    company_source = CASE
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN 'explicit'
        WHEN EXCLUDED.company_source = 'explicit' AND EXCLUDED.company_id IS NOT NULL THEN 'explicit'
        WHEN EXCLUDED.company_id IS NOT NULL THEN 'scope'
        ELSE assets.company_source
    END`

// calcCSegment computes the /24 (IPv4) or /48 (IPv6) network for an IP string.
func calcCSegment(ipStr string) string {
	if ipStr == "" {
		return ""
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return ""
	}
	if ip.To4() != nil {
		// IPv4 /24
		parts := strings.Split(ipStr, ".")
		if len(parts) == 4 {
			return parts[0] + "." + parts[1] + "." + parts[2] + ".0/24"
		}
		return ""
	}
	// IPv6 /48
	_, ipnet, err := net.ParseCIDR(ipStr + "/48")
	if err != nil {
		return ""
	}
	return ipnet.String()
}

// normalizeURL lowercases scheme and host, strips trailing slash from bare roots.
func normalizeURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	s := u.String()
	if strings.HasSuffix(s, "/") && u.Path == "/" && u.RawQuery == "" {
		s = strings.TrimSuffix(s, "/")
	}
	return s
}

// parseURL extracts domain, port, service_name from a URL.
func parseURL(raw string) (domain string, port int, serviceName string) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", 0, ""
	}
	domain = strings.ToLower(u.Hostname())
	port = defaultPort(strings.ToLower(u.Scheme), u.Port())
	switch strings.ToLower(u.Scheme) {
	case "https":
		serviceName = "HTTPS"
	case "http":
		serviceName = "HTTP"
	default:
		serviceName = strings.ToUpper(u.Scheme)
	}
	return
}

func marshalJSONBArray(items []map[string]any) (string, error) {
	// SQLite 版:JSONB 列即 TEXT,直接输出 JSON 数组(上游手工拼 PG 数组
	// 字面量的转义逻辑不再需要)。
	b, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func marshalStringArray(items []string) string {
	if items == nil {
		return "[]"
	}
	b, _ := json.Marshal(items)
	return string(b)
}

func marshalPortServices(ps []PortService) (string, error) {
	items := make([]map[string]any, len(ps))
	for i, p := range ps {
		items[i] = map[string]any{"port": p.Port, "service": p.Service}
	}
	return marshalJSONBArray(items)
}

// nullableInt64 returns sql.NullInt64.
func nullableInt(v int) interface{} {
	if v == 0 {
		return nil
	}
	return v
}

// =====================================================================
// UpsertRootDomain
// =====================================================================

// UpsertRootDomainReq is the input for UpsertRootDomain.
type UpsertRootDomainReq struct {
	Domain string
	ICP    string
	TaskID int64
	// CompanyID 显式公司覆盖(导入指定公司);nil = 范围规则自动归属
	CompanyID *int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertRootDomain idempotently inserts or merges a root domain asset.
func (s *AssetStore) UpsertRootDomain(req UpsertRootDomainReq) (int64, error) {
	domain := DomainKey(req.Domain)
	if domain == "" {
		return 0, fmt.Errorf("domain is required")
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertRootDomain(req)
		})
	}
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP(domain, "", req.ICP)
	})
	if err != nil {
		return 0, err
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	var icpVal any
	if req.ICP != "" {
		icpVal = req.ICP
	}

	var id int64
	err = s.tx.QueryRow(`
INSERT INTO assets(type, domain, root_domain, icp, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch)
VALUES ('root_domain', ?1, ?1, ?2, ?3, ?4, ?5, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (domain) WHERE type = 'root_domain' DO UPDATE SET
    icp        = COALESCE(EXCLUDED.icp, assets.icp)`+companyAttributionUpsertSet+`,
    task_ids   = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids),
    extra      = json_merge_objects(assets.extra, EXCLUDED.extra),
    last_seen  = now()`+assetEnrichmentUpsertSet+`
RETURNING id`, append([]any{domain, icpVal, bindCompany(companyID), companySource, taskIDs},
		newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner,
			req.Extra, req.SourceType, req.SourceDetail, req.BatchKey).values()...)...,
	).Scan(&id)
	if err != nil {
		return 0, err
	}
	if err := writeRootDomainDetailTx(s.tx, id, domain, req.ICP); err != nil {
		return 0, err
	}
	return id, nil
}

// AssetAnnotation is the human-annotation patch input. Every field updates
// only when non-nil/non-slice; pointer enums accept ” (clear) plus their
// listed values when non-nil.
type AssetAnnotation struct {
	Note        *string
	Tags        []string
	Importance  *string // nil=不改;非 nil: high|medium|low|''(空=清)
	AssetStatus *string // nil=不改;非 nil: alive|offline|''(空=清)
}

var validImportance = map[string]bool{"": true, "high": true, "medium": true, "low": true}
var validAssetStatus = map[string]bool{"": true, "alive": true, "offline": true}

// AssetProbeInfo is one liveness probe result persisted under extra.probe.
// Status is alive/offline; Target/Method describe what was probed; Error is the
// network error when offline (or a fallback note when alive via TCP).
type AssetProbeInfo struct {
	Status     string `json:"status"`
	Target     string `json:"target,omitempty"`
	Method     string `json:"method,omitempty"`
	StatusCode int    `json:"status_code,omitempty"`
	LatencyMS  int64  `json:"latency_ms,omitempty"`
	Error      string `json:"error,omitempty"`
	At         string `json:"at,omitempty"`
}

// AssetProbeResult pairs an asset id with its liveness result (batch writer).
type AssetProbeResult struct {
	ID   int64          `json:"id"`
	Info AssetProbeInfo `json:"info"`
}

// RecordAssetProbe writes the automatic liveness result. alive refreshes
// last_seen; offline leaves it at the last successful sighting. extra.probe is
// merged via JSON1 so unrelated enrichment keys are preserved.
func (s *AssetStore) RecordAssetProbe(id int64, p AssetProbeInfo) error {
	if id <= 0 {
		return fmt.Errorf("asset id is required")
	}
	if p.Status != "alive" && p.Status != "offline" {
		return fmt.Errorf("probe status 只接受 alive|offline,收到 %q", p.Status)
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if s.tx != nil {
		if err := recordAssetProbeTx(s.tx, id, p, string(raw)); err != nil {
			return err
		}
		return reconcileProbeHostsTx(s.tx, id, p.At)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := recordAssetProbeTx(tx, id, p, string(raw)); err != nil {
		return err
	}
	// A live service proves its host reachable, and a host whose child is
	// online must not stay offline. Re-derive every affected host in the same
	// transaction so the tree and the status filters agree.
	if err := reconcileProbeHostsTx(tx, id, p.At); err != nil {
		return err
	}
	return tx.Commit()
}

func recordAssetProbeTx(tx *sql.Tx, id int64, p AssetProbeInfo, raw string) error {
	query := `UPDATE assets SET
    asset_status = ?2,
    last_seen    = CASE WHEN ?2='alive' THEN CURRENT_TIMESTAMP ELSE last_seen END,
    status_code  = CASE WHEN ?4 > 0 THEN ?4 ELSE status_code END,
    updated_at   = CURRENT_TIMESTAMP,
    extra        = CASE
        WHEN json_valid(COALESCE(NULLIF(extra,''),'{}')) THEN
            CASE WHEN json_type(COALESCE(NULLIF(extra,''),'{}')) = 'object'
                 THEN json_set(COALESCE(NULLIF(extra,''),'{}'), '$.probe', json(?3))
                 ELSE json_object('probe', json(?3))
            END
        ELSE json_object('probe', json(?3))
    END
WHERE id = ?1`
	if _, err := tx.Exec(query, id, p.Status, raw, p.StatusCode); err != nil {
		return err
	}
	online := "offline"
	if p.Status == "alive" {
		online = "online"
	}
	return applyAssetOnlineStatusTx(tx, id, online, "probe", p.Method, int(p.LatencyMS), p.At)
}

// RecordAssetProbes writes a batch in one transaction. Probe jobs use this to
// avoid one fsync per asset while scanning tens of thousands of rows. Host
// reconciliation runs once per affected host after all results are written, so
// the batch outcome does not depend on result order (a host probe and its
// service probe can land in the same batch).
func (s *AssetStore) RecordAssetProbes(items []AssetProbeResult) error {
	if len(items) == 0 {
		return nil
	}
	return s.RunInTx(func(tx *AssetStore) error {
		hosts := map[int64]string{}
		for _, it := range items {
			if it.ID <= 0 {
				return fmt.Errorf("asset id is required")
			}
			if it.Info.Status != "alive" && it.Info.Status != "offline" {
				return fmt.Errorf("probe status 只接受 alive|offline,收到 %q", it.Info.Status)
			}
			raw, err := json.Marshal(it.Info)
			if err != nil {
				return err
			}
			if err := recordAssetProbeTx(tx.tx, it.ID, it.Info, string(raw)); err != nil {
				return err
			}
			ids, err := probeAffectedHostIDsTx(tx.tx, it.ID)
			if err != nil {
				return err
			}
			for _, id := range ids {
				if at := it.Info.At; at != "" {
					hosts[id] = at
				} else if _, ok := hosts[id]; !ok {
					hosts[id] = ""
				}
			}
		}
		for id, at := range hosts {
			if err := reconcileProbeHostTx(tx.tx, id, at); err != nil {
				return err
			}
		}
		return nil
	})
}

// UpdateAssetAnnotation patches the human-annotation columns of one asset.
// Type/identity columns are intentionally unreachable through this path.
func (s *AssetStore) UpdateAssetAnnotation(id int64, ann AssetAnnotation) error {
	if ann.Importance != nil && !validImportance[*ann.Importance] {
		return fmt.Errorf("importance 只接受 high|medium|low|空,收到 %q", *ann.Importance)
	}
	if ann.AssetStatus != nil && !validAssetStatus[*ann.AssetStatus] {
		return fmt.Errorf("asset_status 只接受 alive|offline|空,收到 %q", *ann.AssetStatus)
	}
	set, args := []string{}, []any{}
	if ann.Note != nil {
		set = append(set, "note = ?")
		args = append(args, *ann.Note)
	}
	if ann.Tags != nil {
		set = append(set, "tags = ?")
		args = append(args, marshalStringArray(ann.Tags))
	}
	if ann.Importance != nil {
		set = append(set, "importance = ?")
		args = append(args, *ann.Importance)
	}
	if ann.AssetStatus != nil {
		set = append(set, "asset_status = ?")
		args = append(args, *ann.AssetStatus)
	}
	if len(set) == 0 {
		return fmt.Errorf("无可更新的标注字段(至少提供 note/tags/importance/asset_status 之一)")
	}
	if s.tx != nil {
		return updateAssetAnnotationTx(s.tx, id, ann, set, args)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := updateAssetAnnotationTx(tx, id, ann, set, args); err != nil {
		return err
	}
	return tx.Commit()
}

func updateAssetAnnotationTx(tx *sql.Tx, id int64, ann AssetAnnotation, set []string, args []any) error {
	args = append(args, id)
	if _, err := tx.Exec(`UPDATE assets SET `+strings.Join(set, ", ")+` WHERE id = ?`, args...); err != nil {
		return err
	}
	if ann.AssetStatus == nil {
		return nil
	}
	online := "unknown"
	switch *ann.AssetStatus {
	case "alive":
		online = "online"
	case "offline":
		online = "offline"
	}
	return applyAssetOnlineStatusTx(tx, id, online, "annotation", "manual", 0, "")
}

// ErrAssetIPInvalid marks a non-address value in an asset's ip field. Both
// insert_assets and the asset API report it per item with the item index, so one
// bad entry never costs the rest of the batch.
var ErrAssetIPInvalid = errors.New("invalid asset ip")

// ValidateAssetIP keeps hostnames out of assets.ip. Network attribution casts
// that column to inet (see try_inet in schema.sql), so a hostname stored here is
// silently invisible to every IP/CIDR scope rule — the asset simply never gets
// attributed and nobody can tell why. The message states the fix rather than
// just the fault, so an agent can correct the item on its next turn. An empty
// value is accepted: the ip field is optional for service and endpoint assets.
func ValidateAssetIP(value string) error {
	if value == "" || net.ParseIP(value) != nil {
		return nil
	}
	return fmt.Errorf(
		"%w: ip 必须是 IPv4/IPv6 地址，收到 %q。若这是主机名，请改用 type=subdomain 并填 domain 字段；"+
			"若确实要登记地址，请先解析出 A/AAAA 记录，再用解析出的地址填 ip",
		ErrAssetIPInvalid, value)
}

// =====================================================================
// UpsertIP
// =====================================================================

// UpsertIPReq is the input for UpsertIP.
type UpsertIPReq struct {
	IP           string
	BoundDomains []string
	OpenPorts    []PortService
	TaskID       int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
	// CompanyID 显式公司覆盖(导入指定公司);nil = 范围规则自动归属
	CompanyID *int64
}

// UpsertIP idempotently inserts or merges an IP asset.
func (s *AssetStore) UpsertIP(req UpsertIPReq) (int64, error) {
	if req.IP == "" {
		return 0, fmt.Errorf("ip is required")
	}
	if err := ValidateAssetIP(req.IP); err != nil {
		return 0, err
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertIP(req)
		})
	}
	cseg := calcCSegment(req.IP)
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP("", req.IP, "")
	})
	if err != nil {
		return 0, err
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	boundDomains := marshalStringArray(req.BoundDomains)
	openPortsJSON, err := marshalPortServices(req.OpenPorts)
	if err != nil {
		return 0, err
	}

	var csegVal any
	if cseg != "" {
		csegVal = cseg
	}

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	var id int64
	err = s.tx.QueryRow(`
INSERT INTO assets(type, ip, c_segment, bound_domains, open_ports, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch)
VALUES ('ip', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (ip) WHERE type = 'ip' DO UPDATE SET
    bound_domains = json_merge_distinct(assets.bound_domains, EXCLUDED.bound_domains),
    open_ports    = json_merge_ports(assets.open_ports, EXCLUDED.open_ports),
    c_segment  = COALESCE(assets.c_segment, EXCLUDED.c_segment)`+companyAttributionUpsertSet+`,
    task_ids   = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids),
    last_seen  = now()`+assetEnrichmentUpsertSet+`
RETURNING id`, append([]any{req.IP, csegVal, boundDomains, openPortsJSON, bindCompany(companyID), companySource, taskIDs}, ea.values()...)...).Scan(&id)
	if err != nil {
		return 0, err
	}
	if err := writeIPDetailTx(s.tx, id, req.IP, cseg, req.ASN, req.Org, req.Country, req.City, req.OS, req.Banner); err != nil {
		return 0, err
	}
	return id, nil
}

// AppendIPPort appends a {port, service} entry to an existing IP asset's open_ports.
func (s *AssetStore) AppendIPPort(ipStr string, port int, serviceName string) error {
	if ipStr == "" || port == 0 {
		return nil
	}
	entry, _ := json.Marshal(map[string]any{"port": port, "service": serviceName})
	_, err := s.db.Exec(`
UPDATE assets SET
    open_ports = json_merge_ports(open_ports, ?1),
    last_seen = now()
WHERE type = 'ip' AND ip = ?2`, string(entry), ipStr)
	return err
}

// AppendIPBoundDomain appends a domain to an existing IP asset's bound_domains.
func (s *AssetStore) AppendIPBoundDomain(ipStr, domain string) error {
	if ipStr == "" || domain == "" {
		return nil
	}
	_, err := s.db.Exec(`
UPDATE assets SET
    bound_domains = json_merge_distinct(bound_domains, ?1),
    last_seen = now()
WHERE type = 'ip' AND ip = ?2`, domain, ipStr)
	return err
}

// =====================================================================
// UpsertSubdomain
// =====================================================================

// UpsertSubdomainReq is the input for UpsertSubdomain.
type UpsertSubdomainReq struct {
	// CompanyID 显式公司覆盖(导入指定公司);nil = 范围规则自动归属
	CompanyID *int64

	Domain      string
	RecordType  string
	RecordValue []string
	ICP         string
	TaskID      int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertSubdomain idempotently inserts or merges a subdomain asset and triggers
// side effects: root_domain upsert + IP bound_domains update.
func (s *AssetStore) UpsertSubdomain(req UpsertSubdomainReq) (id int64, err error) {
	domain := DomainKey(req.Domain)
	if domain == "" {
		return 0, fmt.Errorf("domain is required")
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertSubdomain(req)
		})
	}

	rootDomain, _ := RootDomain(domain)
	if rootDomain == "" {
		rootDomain = domain
	}

	// Resolve by root domain first, then the asset's exact normalized ICP.
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP(rootDomain, "", req.ICP)
	})
	if err != nil {
		return 0, err
	}

	// side effect 1: ensure root domain exists(批次/来源/显式公司随传播)
	_, _ = s.UpsertRootDomain(UpsertRootDomainReq{
		Domain:    rootDomain,
		TaskID:    req.TaskID,
		CompanyID: req.CompanyID,
		BatchKey:  req.BatchKey, SourceType: req.SourceType, SourceDetail: req.SourceDetail,
	})

	// side effect 2: if A/AAAA record, upsert each IP + bind domain.
	// RecordValue is []string; each element may itself be comma-separated (legacy).
	var ipStr string // first valid IP, used for the subdomain row itself
	if req.RecordType == "A" || req.RecordType == "AAAA" {
		for _, rv := range req.RecordValue {
			for _, part := range strings.Split(rv, ",") {
				candidate := strings.TrimSpace(part)
				if candidate == "" || net.ParseIP(candidate) == nil {
					continue
				}
				if ipStr == "" {
					ipStr = candidate
				}
				_, _ = s.UpsertIP(UpsertIPReq{
					IP:           candidate,
					BoundDomains: []string{domain},
					TaskID:       req.TaskID,
					OS:           req.OS, Country: req.Country, City: req.City, ASN: req.ASN, Org: req.Org,
					SourceType: req.SourceType, SourceDetail: req.SourceDetail, BatchKey: req.BatchKey,
					CompanyID: req.CompanyID,
				})
			}
		}
	}

	cseg := calcCSegment(ipStr)
	if companySource == "scope" && companyID == nil && ipStr != "" {
		companyID, _ = s.resolveCompanyWithICP("", ipStr, "")
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	var icpVal, csegVal, ipVal any
	if req.ICP != "" {
		icpVal = req.ICP
	}
	if cseg != "" {
		csegVal = cseg
	}
	if ipStr != "" {
		ipVal = ipStr
	}
	recordType := req.RecordType
	recordValueArr := marshalStringArray(req.RecordValue)

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	err = s.tx.QueryRow(`
INSERT INTO assets(type, domain, root_domain, record_type, record_value, ip, c_segment, icp, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch)
VALUES ('subdomain', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (domain, COALESCE(record_type,'')) WHERE type = 'subdomain' DO UPDATE SET
    ip           = COALESCE(EXCLUDED.ip, assets.ip),
    c_segment    = COALESCE(EXCLUDED.c_segment, assets.c_segment),
    icp          = COALESCE(EXCLUDED.icp, assets.icp)`+companyAttributionUpsertSet+`,
    task_ids     = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids),
    record_value = json_merge_distinct(assets.record_value, EXCLUDED.record_value),
    last_seen    = now()`+assetEnrichmentUpsertSet+`
RETURNING id`, append([]any{domain, rootDomain, recordType, recordValueArr, ipVal, csegVal, icpVal, bindCompany(companyID), companySource, taskIDs}, ea.values()...)...).Scan(&id)
	if err != nil {
		return 0, err
	}
	resolved := req.RecordType == "A" || req.RecordType == "AAAA"
	if err := writeSubdomainDetailTx(s.tx, id, domain, rootDomain, resolved); err != nil {
		return 0, err
	}
	return id, nil
}

// =====================================================================
// UpsertApp
// =====================================================================

// UpsertAppReq is the input for UpsertApp.
type UpsertAppReq struct {
	Name        string
	BundleID    string
	Category    string
	Description string
	ICP         string
	CompanyID   *int64 // explicit override; nil = exact ICP auto-attribution when available
	TaskID      int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertApp idempotently inserts or merges an app asset.
func (s *AssetStore) UpsertApp(req UpsertAppReq) (int64, error) {
	if req.Name == "" {
		return 0, fmt.Errorf("app name is required")
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertApp(req)
		})
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	var bundleVal, catVal, descVal, icpVal, companyIDVal any
	companySource := "scope"
	if req.BundleID != "" {
		bundleVal = req.BundleID
	}
	if req.Category != "" {
		catVal = req.Category
	}
	if req.Description != "" {
		descVal = req.Description
	}
	if req.ICP != "" {
		icpVal = req.ICP
	}
	if req.CompanyID != nil {
		companyIDVal = *req.CompanyID
		companySource = "explicit"
	} else {
		companyID, err := s.resolveCompanyWithICP("", "", req.ICP)
		if err != nil {
			return 0, err
		}
		if companyID != nil {
			companyIDVal = *companyID
		}
	}

	var id int64
	var err error

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	if req.BundleID != "" {
		err = s.tx.QueryRow(`
INSERT INTO assets(type, bundle_id, app_name, category, app_description, app_icp, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch)
VALUES ('app', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (bundle_id) WHERE type = 'app' AND bundle_id IS NOT NULL DO UPDATE SET
    app_name        = COALESCE(EXCLUDED.app_name, assets.app_name),
    category        = COALESCE(EXCLUDED.category, assets.category),
    app_description = COALESCE(EXCLUDED.app_description, assets.app_description),
    app_icp         = COALESCE(EXCLUDED.app_icp, assets.app_icp),
    company_id      = CASE
        WHEN EXCLUDED.company_source = 'explicit' THEN EXCLUDED.company_id
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN assets.company_id
        ELSE COALESCE(EXCLUDED.company_id, assets.company_id)
    END,
    company_source  = CASE
        WHEN EXCLUDED.company_source = 'explicit' THEN 'explicit'
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN 'explicit'
        WHEN EXCLUDED.company_id IS NOT NULL THEN 'scope'
        ELSE assets.company_source
    END,
    task_ids        = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids),
    last_seen       = now()`+assetEnrichmentUpsertSet+`
RETURNING id`, append([]any{bundleVal, req.Name, catVal, descVal, icpVal, companyIDVal, companySource, taskIDs}, ea.values()...)...).Scan(&id)
	} else {
		err = s.tx.QueryRow(`
INSERT INTO assets(type, bundle_id, app_name, category, app_description, app_icp, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch)
VALUES ('app', NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (app_name) WHERE type = 'app' AND bundle_id IS NULL DO UPDATE SET
    category        = COALESCE(EXCLUDED.category, assets.category),
    app_description = COALESCE(EXCLUDED.app_description, assets.app_description),
    app_icp         = COALESCE(EXCLUDED.app_icp, assets.app_icp),
    company_id      = CASE
        WHEN EXCLUDED.company_source = 'explicit' THEN EXCLUDED.company_id
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN assets.company_id
        ELSE COALESCE(EXCLUDED.company_id, assets.company_id)
    END,
    company_source  = CASE
        WHEN EXCLUDED.company_source = 'explicit' THEN 'explicit'
        WHEN assets.company_source = 'explicit' AND assets.company_id IS NOT NULL THEN 'explicit'
        WHEN EXCLUDED.company_id IS NOT NULL THEN 'scope'
        ELSE assets.company_source
    END,
    task_ids        = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids),
    last_seen       = now()`+assetEnrichmentUpsertSet+`
RETURNING id`, append([]any{req.Name, catVal, descVal, icpVal, companyIDVal, companySource, taskIDs}, ea.values()...)...).Scan(&id)
	}
	if err != nil {
		return 0, err
	}
	if err := writeAppDetailTx(s.tx, id, req.BundleID, req.Name, req.Category, req.Description, req.ICP); err != nil {
		return 0, err
	}
	return id, nil
}

// =====================================================================
// UpsertHTTPService
// =====================================================================

// UpsertHTTPServiceReq is the input for UpsertHTTPService.
type UpsertHTTPServiceReq struct {
	URL           string
	Technologies  []string
	StatusCode    *int
	ContentLength *int64
	PageTitle     string
	FaviconMMH3   string
	Auth          []map[string]any
	IP            string // optional, from async DNS
	TaskID        int64
	// CompanyID 显式公司覆盖(导入指定公司);nil = 范围规则自动归属
	CompanyID *int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertHTTPService inserts or merges an HTTP service asset. Domain, port,
// service_name, and root_domain are auto-extracted from URL.
func (s *AssetStore) UpsertHTTPService(req UpsertHTTPServiceReq) (int64, error) {
	if req.URL == "" {
		return 0, fmt.Errorf("url is required")
	}
	if err := ValidateAssetIP(req.IP); err != nil {
		return 0, err
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertHTTPService(req)
		})
	}
	normURL := normalizeURL(req.URL)
	domain, port, serviceName := parseURL(normURL)
	rootDomain, _ := RootDomain(domain)
	if rootDomain == "" {
		rootDomain = domain
	}

	cseg := calcCSegment(req.IP)
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP(rootDomain, req.IP, "")
	})
	if err != nil {
		return 0, err
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	techsArr := marshalStringArray(req.Technologies)
	authJSON, err := marshalJSONBArray(req.Auth)
	if err != nil {
		return 0, err
	}

	var domainVal, ipVal, csegVal, titleVal, faviconVal any
	if domain != "" {
		domainVal = domain
	}
	if req.IP != "" {
		ipVal = req.IP
	}
	if cseg != "" {
		csegVal = cseg
	}
	if req.PageTitle != "" {
		titleVal = req.PageTitle
	}
	if req.FaviconMMH3 != "" {
		faviconVal = req.FaviconMMH3
	}

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	var id int64
	err = s.tx.QueryRow(`
INSERT INTO assets(
    type, url, service_type, service_name, domain, ip, port, root_domain,
    c_segment, favicon_mmh3, technologies, status_code, content_length, page_title,
    auth, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch
)
VALUES (
    'service', ?1, 'http', ?2, ?3, ?4, ?5, ?6,
    ?7, ?8, ?9, ?10, ?11, ?12,
    ?13, ?14, ?15, ?16, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
)
ON CONFLICT (url) WHERE type = 'service' AND service_type = 'http' DO UPDATE SET
    status_code    = COALESCE(EXCLUDED.status_code,    assets.status_code),
    content_length = COALESCE(EXCLUDED.content_length, assets.content_length),
    page_title     = COALESCE(EXCLUDED.page_title,     assets.page_title),
    favicon_mmh3   = COALESCE(EXCLUDED.favicon_mmh3,   assets.favicon_mmh3),
    ip             = COALESCE(EXCLUDED.ip,             assets.ip),
    c_segment      = COALESCE(EXCLUDED.c_segment,      assets.c_segment),
    technologies   = json_merge_distinct(assets.technologies, EXCLUDED.technologies),
    auth           = json_merge_distinct(assets.auth, EXCLUDED.auth),
    task_ids       = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids)`+companyAttributionUpsertSet+`,
    last_seen      = now()`+assetEnrichmentUpsertSet+`
RETURNING id`,
		append([]any{
			normURL, serviceName, domainVal, ipVal, nullableInt(port), rootDomain,
			csegVal, faviconVal, techsArr, req.StatusCode, req.ContentLength, titleVal,
			authJSON, bindCompany(companyID), companySource, taskIDs,
		}, ea.values()...)...,
	).Scan(&id)
	if err != nil {
		return 0, err
	}

	// side effects: register root_domain + subdomain as their own assets too
	s.linkHostAssets(domain, rootDomain, req.TaskID, ea, req.CompanyID)
	if req.IP != "" {
		var boundDomains []string
		if domain != "" {
			boundDomains = []string{domain}
		}
		var openPorts []PortService
		if port > 0 {
			openPorts = []PortService{{Port: port, Service: serviceName}}
		}
		_, _ = s.UpsertIP(UpsertIPReq{
			IP:           req.IP,
			BoundDomains: boundDomains,
			OpenPorts:    openPorts,
			TaskID:       req.TaskID,
			OS:           req.OS, Country: req.Country, City: req.City, ASN: req.ASN, Org: req.Org,
			SourceType: req.SourceType, SourceDetail: req.SourceDetail, BatchKey: req.BatchKey,
			CompanyID: req.CompanyID,
		})
	}
	var taskIDsList []int64
	if req.TaskID > 0 {
		taskIDsList = []int64{req.TaskID}
	}
	ipAssetID, resolvedIP := resolveIPAssetTx(s.tx, req.IP, domain)
	serviceID, _, err := ensureServiceAssetTx(s.tx, id, ipAssetID, resolvedIP, domain, port, "tcp", serviceName, taskIDsList)
	if err != nil {
		return 0, err
	}
	if err := writeWebPageDetailTx(s.tx, id, serviceID, normURL, port, req.StatusCode,
		req.PageTitle, req.FaviconMMH3, req.ContentLength, req.Technologies); err != nil {
		return 0, err
	}
	return id, nil
}

// =====================================================================
// UpsertOtherService
// =====================================================================

// UpsertOtherServiceReq is the input for UpsertOtherService.
type UpsertOtherServiceReq struct {
	Domain      string // domain or ip required
	IP          string
	Port        int
	ServiceName string
	Auth        []map[string]any
	TaskID      int64
	// CompanyID 显式公司覆盖(导入指定公司);nil = 范围规则自动归属
	CompanyID *int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertOtherService inserts or merges a non-HTTP service asset.
func (s *AssetStore) UpsertOtherService(req UpsertOtherServiceReq) (int64, error) {
	if req.Domain == "" && req.IP == "" {
		return 0, fmt.Errorf("domain or ip is required")
	}
	if err := ValidateAssetIP(req.IP); err != nil {
		return 0, err
	}
	if req.Port == 0 {
		return 0, fmt.Errorf("port is required")
	}
	if req.ServiceName == "" {
		return 0, fmt.Errorf("service_name is required")
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertOtherService(req)
		})
	}
	// normalize service_name (lowercase) so the (domain,ip,port,service_name)
	// dedup key doesn't split "SSH" and "ssh" into separate rows.
	serviceName := strings.ToLower(strings.TrimSpace(req.ServiceName))

	domain := DomainKey(req.Domain)
	var rootDomain string
	if domain != "" {
		rootDomain, _ = RootDomain(domain)
		if rootDomain == "" {
			rootDomain = domain
		}
	}

	cseg := calcCSegment(req.IP)
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP(rootDomain, req.IP, "")
	})
	if err != nil {
		return 0, err
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	authJSON, err := marshalJSONBArray(req.Auth)
	if err != nil {
		return 0, err
	}

	var domainVal, rootDomainVal, ipVal, csegVal any
	if domain != "" {
		domainVal = domain
	}
	if rootDomain != "" {
		rootDomainVal = rootDomain
	}
	if req.IP != "" {
		ipVal = req.IP
	}
	if cseg != "" {
		csegVal = cseg
	}

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	var id int64
	err = s.tx.QueryRow(`
INSERT INTO assets(
    type, service_type, service_name, domain, ip, port, root_domain,
    c_segment, auth, company_id, company_source, task_ids, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch
)
VALUES ('service', 'other', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (COALESCE(domain,''), COALESCE(ip,''), port, service_name) WHERE type = 'service' AND service_type = 'other' DO UPDATE SET
    domain     = COALESCE(EXCLUDED.domain,     assets.domain),
    ip         = COALESCE(EXCLUDED.ip,         assets.ip),
    c_segment  = COALESCE(EXCLUDED.c_segment,  assets.c_segment),
    auth       = json_merge_distinct(assets.auth, EXCLUDED.auth),
    task_ids   = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids)`+companyAttributionUpsertSet+`,
    last_seen  = now()`+assetEnrichmentUpsertSet+`
RETURNING id`,
		append([]any{
			serviceName, domainVal, ipVal, req.Port, rootDomainVal,
			csegVal, authJSON, bindCompany(companyID), companySource, taskIDs,
		}, ea.values()...)...,
	).Scan(&id)
	if err != nil {
		return 0, err
	}

	// side effects
	if req.IP != "" && req.Port > 0 {
		var boundDomains []string
		if domain != "" {
			boundDomains = []string{domain}
		}
		_, _ = s.UpsertIP(UpsertIPReq{
			IP:           req.IP,
			BoundDomains: boundDomains,
			OpenPorts:    []PortService{{Port: req.Port, Service: serviceName}},
			TaskID:       req.TaskID,
			OS:           req.OS, Country: req.Country, City: req.City, ASN: req.ASN, Org: req.Org,
			SourceType: req.SourceType, SourceDetail: req.SourceDetail, BatchKey: req.BatchKey,
			CompanyID: req.CompanyID,
		})
	}
	s.linkHostAssets(domain, rootDomain, req.TaskID, ea, req.CompanyID)
	ipAssetID, _ := resolveIPAssetTx(s.tx, req.IP, domain)
	if err := writeServiceDetailTx(s.tx, id, ipAssetID, req.Port, "tcp", "other", serviceName); err != nil {
		return 0, err
	}
	return id, nil
}

// linkHostAssets ensures a service/endpoint's host is also registered as its own
// root_domain and (when it's a real subdomain, not the apex or an IP) subdomain
// asset — so those asset types stay populated and can anchor task scope. Best-effort.
// ea 的批次/来源字段随传播(geo 不带:根域行不承载地理位置),保证批次回滚可见;
// 显式公司同样随传播(导入指定公司时级联行同归属)。
func (s *AssetStore) linkHostAssets(domain, rootDomain string, taskID int64, ea enrichmentArgs, companyID *int64) {
	if rootDomain != "" {
		_, _ = s.UpsertRootDomain(UpsertRootDomainReq{
			Domain: rootDomain, TaskID: taskID, CompanyID: companyID,
			SourceType: ea.sourceType, SourceDetail: unmarshalSourceDetail(ea.sourceDetailJSON), BatchKey: ea.batchID,
		})
	}
	if domain != "" && domain != rootDomain && net.ParseIP(domain) == nil {
		_, _ = s.UpsertSubdomain(UpsertSubdomainReq{
			Domain: domain, TaskID: taskID, CompanyID: companyID,
			SourceType: ea.sourceType, SourceDetail: unmarshalSourceDetail(ea.sourceDetailJSON), BatchKey: ea.batchID,
		})
	}
}

// unmarshalSourceDetail 把 marshal 过的 source_detail JSON 还原成 map(传播用)。
func unmarshalSourceDetail(raw string) map[string]any {
	if raw == "" || raw == "{}" {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return nil
	}
	return m
}

// =====================================================================
// UpsertEndpoint
// =====================================================================

// UpsertEndpointReq is the input for UpsertEndpoint.
type UpsertEndpointReq struct {
	URL    string
	Method string
	Params []map[string]any
	IP     string // optional
	TaskID int64
	// CompanyID 显式公司覆盖;nil = 范围规则自动归属
	CompanyID *int64
	// enrichment/provenance(引擎导入/来源追踪;空值=不提供,保留既有)
	OS           string
	Country      string
	City         string
	ASN          string
	Org          string
	Banner       string
	Extra        map[string]any
	SourceType   string
	SourceDetail map[string]any
	BatchKey     string
}

// UpsertEndpoint inserts or merges an endpoint asset. Domain, port, root_domain
// are auto-extracted from the URL.
func (s *AssetStore) UpsertEndpoint(req UpsertEndpointReq) (int64, error) {
	if req.URL == "" {
		return 0, fmt.Errorf("url is required")
	}
	if req.Method == "" {
		return 0, fmt.Errorf("method is required")
	}
	if err := ValidateAssetIP(req.IP); err != nil {
		return 0, err
	}
	if s.tx == nil {
		return s.withCompanyScopeMutation(func(scoped *AssetStore) (int64, error) {
			return scoped.UpsertEndpoint(req)
		})
	}
	method := strings.ToUpper(req.Method)
	normURL := normalizeURL(req.URL)
	domain, port, _ := parseURL(normURL)
	rootDomain, _ := RootDomain(domain)
	if rootDomain == "" {
		rootDomain = domain
	}

	cseg := calcCSegment(req.IP)
	companyID, companySource, err := resolveAttribution(req.CompanyID, func() (*int64, error) {
		return s.resolveCompanyWithICP(rootDomain, req.IP, "")
	})
	if err != nil {
		return 0, err
	}

	var taskIDs string
	if req.TaskID > 0 {
		taskIDs = fmt.Sprintf("[%d]", req.TaskID)
	} else {
		taskIDs = "[]"
	}

	paramsJSON, err := marshalJSONBArray(req.Params)
	if err != nil {
		return 0, err
	}

	var domainVal, rootDomainVal, ipVal, csegVal any
	if domain != "" {
		domainVal = domain
	}
	if rootDomain != "" {
		rootDomainVal = rootDomain
	}
	if req.IP != "" {
		ipVal = req.IP
	}
	if cseg != "" {
		csegVal = cseg
	}

	ea := newEnrichmentArgs(req.OS, req.Country, req.City, req.ASN, req.Org, req.Banner, req.Extra, req.SourceType, req.SourceDetail, req.BatchKey)
	var id int64
	err = s.tx.QueryRow(`
INSERT INTO assets(
    type, url, method, domain, ip, port, root_domain,
    params, company_id, company_source, task_ids, c_segment, os, country, city, asn, org, banner, extra, source_type, source_detail, batch_id, created_by_batch
)
VALUES ('endpoint', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (url, method) WHERE type = 'endpoint' DO UPDATE SET
    params     = json_merge_params(assets.params, EXCLUDED.params),
    ip         = COALESCE(EXCLUDED.ip,        assets.ip),
    c_segment  = COALESCE(EXCLUDED.c_segment, assets.c_segment),
    task_ids   = json_merge_distinct(assets.task_ids, EXCLUDED.task_ids)`+companyAttributionUpsertSet+`,
    last_seen  = now()`+assetEnrichmentUpsertSet+`
RETURNING id`,
		append([]any{
			normURL, method, domainVal, ipVal, nullableInt(port), rootDomainVal,
			paramsJSON, bindCompany(companyID), companySource, taskIDs, csegVal,
		}, ea.values()...)...,
	).Scan(&id)
	if err != nil {
		return 0, err
	}
	// side effects: endpoint previously registered none — register its host as
	// root_domain + subdomain(+IP) so those asset types get populated too.
	s.linkHostAssets(domain, rootDomain, req.TaskID, ea, req.CompanyID)
	if req.IP != "" {
		_, _ = s.UpsertIP(UpsertIPReq{
			IP: req.IP, TaskID: req.TaskID,
			OS: req.OS, Country: req.Country, City: req.City, ASN: req.ASN, Org: req.Org,
			SourceType: req.SourceType, SourceDetail: req.SourceDetail, BatchKey: req.BatchKey,
			CompanyID: req.CompanyID,
		})
	}
	if err := writeAPIDetailTx(s.tx, id, 0, method, normURL, port, req.Params, nil, nil); err != nil {
		return 0, err
	}
	return id, nil
}

// =====================================================================
// Query helpers
// =====================================================================

// QueryByType returns assets rows of a given type, newest first.
func (s *AssetStore) QueryByType(typ string, limit, offset int) ([]*Asset, error) {
	if limit <= 0 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	rows, err := s.db.Query(assetSelectCols+`
WHERE type = ?1
ORDER BY last_seen DESC, id DESC
LIMIT ?2 OFFSET ?3`, typ, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

// CountByType returns the total number of assets of a type (for server-side pagination).
func (s *AssetStore) CountByType(typ string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT count(*) FROM assets WHERE type = ?1`, typ).Scan(&n)
	return n, err
}

// QueryByCompany returns assets for a company, optionally filtered by type.
// limit <= 0 means no limit.
func (s *AssetStore) QueryByCompany(companyID int64, typ string, limit, offset int) ([]*Asset, error) {
	q := assetSelectCols + ` WHERE company_id = ?1`
	args := []any{companyID}
	if typ != "" {
		args = append(args, typ)
		q += fmt.Sprintf(` AND type = ?%d`, len(args))
	}
	q += pageClause(&args, limit, offset)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

func (s *AssetStore) CountByCompany(companyID int64, typ string) (int, error) {
	q := `SELECT count(*) FROM assets WHERE company_id = ?1`
	args := []any{companyID}
	if typ != "" {
		args = append(args, typ)
		q += fmt.Sprintf(` AND type = ?%d`, len(args))
	}
	var n int
	err := s.db.QueryRow(q, args...).Scan(&n)
	return n, err
}

func pageClause(args *[]any, limit, offset int) string {
	q := ` ORDER BY last_seen DESC, id DESC`
	if limit > 0 {
		*args = append(*args, limit)
		q += fmt.Sprintf(` LIMIT ?%d`, len(*args))
	}
	if offset > 0 {
		*args = append(*args, offset)
		q += fmt.Sprintf(` OFFSET ?%d`, len(*args))
	}
	return q
}

// QueryByTask returns assets rows that have a given task_id in task_ids.
func (s *AssetStore) QueryByTask(taskID int64, typ string, limit, offset int) ([]*Asset, error) {
	q := assetSelectCols + ` WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)`
	args := []any{taskID}
	if typ != "" {
		args = append(args, typ)
		q += fmt.Sprintf(` AND type = ?%d`, len(args))
	}
	q += pageClause(&args, limit, offset)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return nil, err
	}
	if err := s.hydrateTaskAssetSources(taskID, assets); err != nil {
		return nil, err
	}
	return assets, nil
}

func (s *AssetStore) CountByTask(taskID int64, typ string) (int, error) {
	q := `SELECT count(*) FROM assets WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)`
	args := []any{taskID}
	if typ != "" {
		args = append(args, typ)
		q += fmt.Sprintf(` AND type = ?%d`, len(args))
	}
	var n int
	err := s.db.QueryRow(q, args...).Scan(&n)
	return n, err
}

func (s *AssetStore) CountsByTypeForTask(taskID int64) (map[string]int, error) {
	rows, err := s.db.Query(`SELECT type, COUNT(*) FROM assets WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1) GROUP BY type`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTypeCounts(rows)
}

// DeleteByTaskID removes assets owned only by taskID and detaches taskID from
// assets shared with other tasks. Full task deletion uses the coordinated
// transaction in DeleteTaskCascadePrepared; this method remains for callers
// that explicitly manage only asset associations.
func (s *AssetStore) DeleteByTaskID(taskID int64) (int64, error) {
	res, err := s.db.Exec(`DELETE FROM assets WHERE task_ids = json_array(?1)`, taskID)
	if err != nil {
		return 0, err
	}
	deleted, _ := res.RowsAffected()
	if _, err := s.db.Exec(`UPDATE assets SET task_ids = (SELECT json_group_array(je.value) FROM json_each(task_ids) je WHERE je.value<>?1) WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)`, taskID); err != nil {
		return deleted, err
	}
	return deleted, nil
}

// HostsByTask returns the exact HTTP host candidates attached to a task's
// assets. Domain/IP columns cover root domains, subdomains and non-HTTP
// services; URL covers HTTP services and endpoints.
func (s *AssetStore) HostsByTask(taskID int64) ([]string, error) {
	rows, err := s.db.Query(`
SELECT COALESCE(domain,''), COALESCE(ip,''), COALESCE(url,'')
FROM assets WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	hosts := make(map[string]struct{})
	add := func(host string) {
		host = strings.TrimSpace(strings.ToLower(host))
		if host != "" {
			hosts[host] = struct{}{}
		}
	}
	for rows.Next() {
		var domain, ip, rawURL string
		if err := rows.Scan(&domain, &ip, &rawURL); err != nil {
			return nil, err
		}
		add(domain)
		add(ip)
		if u, err := url.Parse(rawURL); err == nil {
			add(u.Hostname())
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(hosts))
	for host := range hosts {
		out = append(out, host)
	}
	sort.Strings(out)
	return out, nil
}

// HostsForTaskDeletion returns hosts that belong to the task being deleted and
// are not referenced by any other live task. Current-task candidates include
// both task_ids ownership and exploration anchors so legacy seeded assets (which
// were anchor-only) are covered. Protection is host-wide: if another live task
// references any asset for a candidate host, that host's global traffic remains.
func (s *AssetStore) HostsForTaskDeletion(taskID, explorationID int64) ([]string, error) {
	return hostsForTaskDeletion(s.db, taskID, explorationID)
}

type rowsQuerier interface {
	Query(query string, args ...any) (*sql.Rows, error)
}

// hostsForTaskDeletion is shared by the read-only AssetStore API and the task
// deletion transaction. Coordinated traffic deletion must call it through the
// transaction path so asset/anchor writes stay locked until the task delete is
// committed.
func hostsForTaskDeletion(q rowsQuerier, taskID, explorationID int64) ([]string, error) {
	rows, err := q.Query(`
WITH current_assets AS (
  SELECT id FROM assets WHERE EXISTS(SELECT 1 FROM json_each(task_ids) je WHERE je.value=?1)
  UNION
  SELECT ea.asset_id
  FROM exploration_anchors ea
  JOIN exploration_nodes n ON n.id=ea.node_id
  WHERE n.exploration_id=?2
),
other_assets AS (
  SELECT DISTINCT a.id
  FROM assets a
  WHERE EXISTS (
    SELECT 1 FROM tasks t
    WHERE t.id<>?1 AND t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM json_each(a.task_ids) je WHERE je.value=t.id)
  ) OR EXISTS (
    SELECT 1
    FROM exploration_anchors ea
    JOIN exploration_nodes n ON n.id=ea.node_id
    JOIN tasks t ON t.exploration_id=n.exploration_id
    WHERE ea.asset_id=a.id AND t.id<>?1 AND t.deleted_at IS NULL
  )
)
SELECT COALESCE(a.domain,''), COALESCE(a.ip,''), COALESCE(a.url,''), true
FROM assets a JOIN current_assets c ON c.id=a.id
UNION ALL
SELECT COALESCE(a.domain,''), COALESCE(a.ip,''), COALESCE(a.url,''), false
FROM assets a JOIN other_assets o ON o.id=a.id`, taskID, explorationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	candidates := make(map[string]struct{})
	protected := make(map[string]struct{})
	add := func(dst map[string]struct{}, raw string) {
		raw = strings.TrimSpace(strings.ToLower(raw))
		if raw != "" {
			dst[raw] = struct{}{}
		}
	}
	for rows.Next() {
		var domain, ip, rawURL string
		var candidate bool
		if err := rows.Scan(&domain, &ip, &rawURL, &candidate); err != nil {
			return nil, err
		}
		dst := protected
		if candidate {
			dst = candidates
		}
		add(dst, domain)
		add(dst, ip)
		if u, err := url.Parse(rawURL); err == nil {
			add(dst, u.Hostname())
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(candidates))
	for host := range candidates {
		if _, shared := protected[host]; !shared {
			out = append(out, host)
		}
	}
	sort.Strings(out)
	return out, nil
}

const assetSelectCols = `SELECT id, type, company_id, CAST(task_ids AS TEXT),
       COALESCE(domain,''), COALESCE(root_domain,''), COALESCE(ip,''),
       COALESCE(CAST(c_segment AS TEXT),''), port,
       COALESCE(icp,''), CAST(bound_domains AS TEXT), CAST(open_ports AS TEXT), COALESCE(record_type,''),
       CAST(record_value AS TEXT), COALESCE(bundle_id,''), COALESCE(app_name,''),
       COALESCE(category,''), COALESCE(app_description,''), COALESCE(app_icp,''),
       COALESCE(url,''), COALESCE(service_type,''), COALESCE(service_name,''),
       COALESCE(favicon_mmh3,''), status_code, content_length,
       COALESCE(page_title,''), CAST(technologies AS TEXT), CAST(auth AS TEXT),
       COALESCE(method,''), CAST(params AS TEXT), extra, CAST(last_seen AS TEXT),` +
	assetImportSelectCols + `,
       COALESCE(detail_kind,''), COALESCE(online_status,'unknown'),
       COALESCE(activity_level,'unknown'), COALESCE(activity_score,0),
       COALESCE(primary_category_id,0), COALESCE(network_position,'unknown'),
       COALESCE(privilege_count,0), COALESCE(foothold_count,0), COALESCE(access_path_count,0),
       COALESCE(segment_id,0), COALESCE(via_pivot_id,0),
       COALESCE((SELECT label FROM network_segments seg WHERE seg.id=assets.segment_id),''),
       COALESCE((SELECT layer FROM network_segments seg WHERE seg.id=assets.segment_id),''),
       COALESCE((SELECT kind FROM pivots p WHERE p.id=assets.via_pivot_id),''),
       COALESCE((SELECT status FROM pivots p WHERE p.id=assets.via_pivot_id),'')
FROM assets`

// GetByIDs returns assets with the given ids (order preserved by id array order).
func (s *AssetStore) GetByIDs(ids []int64) ([]*Asset, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = fmt.Sprintf("?%d", i+1)
		args[i] = id
	}
	sql := assetSelectCols + " WHERE id IN (" + strings.Join(placeholders, ",") + ") ORDER BY last_seen DESC"
	rows, err := s.db.Query(sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

// DeleteByCompanyID hard-deletes all assets belonging to a company. Returns rows deleted.
func (s *AssetStore) DeleteByCompanyID(companyID int64) (int64, error) {
	res, err := s.db.Exec(`DELETE FROM assets WHERE company_id = ?1`, companyID)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// DeleteByHost hard-deletes every asset whose host exactly matches the given value:
// root_domain / subdomain / service / endpoint (they carry the host in domain or
// root_domain) plus an ip asset and its services/endpoints (ip column). The host is
// normalized the same way it is stored (DomainKey: lowercase/trim/strip trailing dot)
// so matching is exact, not fuzzy. Passing a root domain also removes its subdomains
// and their services/endpoints (they carry root_domain = that host); passing a
// subdomain/IP removes only that host's own assets. Referencing exploration_anchors
// rows are cleaned by ON DELETE CASCADE. Returns rows deleted, grouped by type.
func (s *AssetStore) DeleteByHost(host string) (map[string]int64, error) {
	h := DomainKey(host)
	if h == "" {
		return nil, fmt.Errorf("host is required")
	}
	rows, err := s.db.Query(`
DELETE FROM assets
WHERE domain = ?1 OR root_domain = ?1 OR ip = ?1
RETURNING type`, h)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int64{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		counts[t]++
	}
	return counts, rows.Err()
}

// DeleteByIDs hard-deletes assets by their IDs. Returns the number of rows deleted.
func (s *AssetStore) DeleteByIDs(ids []int64) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = fmt.Sprintf("?%d", i+1)
		args[i] = id
	}
	res, err := s.db.Exec("DELETE FROM assets WHERE id IN ("+strings.Join(placeholders, ",")+")", args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// CountsByType returns asset counts per type.
func (s *AssetStore) CountsByType() (map[string]int, error) {
	rows, err := s.db.Query(`SELECT type, COUNT(*) FROM assets GROUP BY type`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanTypeCounts(rows)
}

func scanTypeCounts(rows *sql.Rows) (map[string]int, error) {
	out := map[string]int{}
	for rows.Next() {
		var typ string
		var cnt int
		if err := rows.Scan(&typ, &cnt); err != nil {
			return nil, err
		}
		out[typ] = cnt
	}
	return out, rows.Err()
}

// scanAssets scans the wide SELECT that covers all type columns.
func scanAssets(rows *sql.Rows) ([]*Asset, error) {
	var out []*Asset
	for rows.Next() {
		a := &Asset{}
		var taskIDsRaw, boundDomainsRaw, openPortsRaw, recordValueRaw, techsRaw, authRaw, paramsRaw, extraRaw []byte
		var tagsRaw, sourceDetailRaw []byte
		var port, statusCode sql.NullInt64
		var contentLength sql.NullInt64
		var companyID sql.NullInt64
		var segmentID, viaPivotID sql.NullInt64
		var osVal, bannerVal sql.NullString
		if err := rows.Scan(
			&a.ID, &a.Type, &companyID, &taskIDsRaw,
			&a.Domain, &a.RootDomain, &a.IP, &a.CSegment, &port,
			&a.ICP, &boundDomainsRaw, &openPortsRaw, &a.RecordType,
			&recordValueRaw, &a.BundleID, &a.AppName,
			&a.Category, &a.AppDescription, &a.AppICP,
			&a.URL, &a.ServiceType, &a.ServiceName,
			&a.FaviconMMH3, &statusCode, &contentLength,
			&a.PageTitle, &techsRaw, &authRaw,
			&a.Method, &paramsRaw, &extraRaw, &a.LastSeen,
			&osVal, &a.Country, &a.City, &a.ASN, &a.Org,
			&bannerVal, &a.Note, &tagsRaw, &a.Importance, &a.AssetStatus,
			&a.SourceType, &sourceDetailRaw, &a.BatchID, &a.CreatedByBatch,
			&a.DetailKind, &a.OnlineStatus, &a.ActivityLevel, &a.ActivityScore,
			&a.PrimaryCategoryID, &a.NetworkPosition, &a.PrivilegeCount,
			&a.FootholdCount, &a.AccessPathCount,
			&segmentID, &viaPivotID,
			&a.SegmentLabel, &a.SegmentLayer, &a.PivotKind, &a.PivotStatus,
		); err != nil {
			return nil, err
		}
		if segmentID.Valid {
			v := segmentID.Int64
			a.SegmentID = &v
		}
		if viaPivotID.Valid {
			v := viaPivotID.Int64
			a.ViaPivotID = &v
		}
		if osVal.Valid && osVal.String != "" {
			v := osVal.String
			a.OS = &v
		}
		if bannerVal.Valid && bannerVal.String != "" {
			v := bannerVal.String
			a.Banner = &v
		}
		if len(tagsRaw) > 0 {
			_ = json.Unmarshal(tagsRaw, &a.Tags)
		}
		if len(sourceDetailRaw) > 0 {
			_ = json.Unmarshal(sourceDetailRaw, &a.SourceDetail)
		}
		if companyID.Valid {
			cid := companyID.Int64
			a.CompanyID = &cid
		}
		if port.Valid {
			p := int(port.Int64)
			a.Port = &p
		}
		if statusCode.Valid {
			sc := int(statusCode.Int64)
			a.StatusCode = &sc
		}
		if contentLength.Valid {
			cl := contentLength.Int64
			a.ContentLength = &cl
		}
		// parse arrays
		if len(taskIDsRaw) > 0 {
			_ = json.Unmarshal(taskIDsRaw, &a.TaskIDs)
		}
		if len(boundDomainsRaw) > 0 {
			_ = json.Unmarshal(boundDomainsRaw, &a.BoundDomains)
		}
		if len(openPortsRaw) > 0 {
			_ = json.Unmarshal(openPortsRaw, &a.OpenPorts)
		}
		if len(recordValueRaw) > 0 {
			_ = json.Unmarshal(recordValueRaw, &a.RecordValue)
		}
		if len(techsRaw) > 0 {
			_ = json.Unmarshal(techsRaw, &a.Technologies)
		}
		if len(authRaw) > 0 {
			_ = json.Unmarshal(authRaw, &a.Auth)
		}
		if len(paramsRaw) > 0 {
			_ = json.Unmarshal(paramsRaw, &a.Params)
		}
		if len(extraRaw) > 0 {
			_ = json.Unmarshal(extraRaw, &a.Extra)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
