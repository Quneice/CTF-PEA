package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strings"
)

// Finding confidence levels. These describe how strongly the reported evidence
// supports the defect; they are independent from the triage status.
const (
	FindingConfidenceConfirmed = "confirmed" // 已独立复现
	FindingConfidenceLikely    = "likely"    // 强证据，但未独立复现
	FindingConfidenceSuspected = "suspected" // 仅报错/迹象/推断
)

// Finding evidence types. They tell the reporter and retester what kind of
// proof exists, which drives both wording and whether a retest is warranted.
const (
	FindingEvidenceOutput = "output" // 回显/命令输出
	FindingEvidenceTime   = "time"   // 时间差/盲注
	FindingEvidenceOOB    = "oob"    // 带外/DNS/HTTP 回调
	FindingEvidenceError  = "error"  // 仅报错信息
	FindingEvidenceOther  = "other"  // 其他
	FindingEvidenceUnknown = "unknown"
)

// NormalizeFindingConfidence returns the canonical value, or "" when invalid.
func NormalizeFindingConfidence(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case FindingConfidenceConfirmed:
		return FindingConfidenceConfirmed
	case FindingConfidenceLikely:
		return FindingConfidenceLikely
	case FindingConfidenceSuspected:
		return FindingConfidenceSuspected
	default:
		return ""
	}
}

// ValidFindingConfidence reports whether s is a known confidence level.
func ValidFindingConfidence(s string) bool { return NormalizeFindingConfidence(s) != "" }

// NormalizeFindingEvidenceType returns the canonical value, or "" when invalid.
func NormalizeFindingEvidenceType(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case FindingEvidenceOutput:
		return FindingEvidenceOutput
	case FindingEvidenceTime:
		return FindingEvidenceTime
	case FindingEvidenceOOB:
		return FindingEvidenceOOB
	case FindingEvidenceError:
		return FindingEvidenceError
	case FindingEvidenceOther:
		return FindingEvidenceOther
	case FindingEvidenceUnknown:
		return FindingEvidenceUnknown
	default:
		return ""
	}
}

// ValidFindingEvidenceType reports whether s is a known evidence type.
func ValidFindingEvidenceType(s string) bool { return NormalizeFindingEvidenceType(s) != "" }

// NormalizeFindingEndpoint canonicalizes a URL/path so the same interface is not
// counted twice because of host case, default port, fragment, trailing slash, or
// query-parameter ordering.
func NormalizeFindingEndpoint(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme == "" || u.Host == "" {
		if i := strings.IndexByte(s, '#'); i >= 0 {
			s = s[:i]
		}
		return strings.TrimRight(s, "/")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	port := u.Port()
	if (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		u.Host = u.Hostname()
	}
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	if u.RawQuery != "" {
		u.RawQuery = u.Query().Encode() // sorted keys
	}
	return u.String()
}

func findingConfidenceRank(s string) int {
	switch NormalizeFindingConfidence(s) {
	case FindingConfidenceConfirmed:
		return 3
	case FindingConfidenceLikely:
		return 2
	case FindingConfidenceSuspected:
		return 1
	default:
		return 0
	}
}

func findingSeverityRank(s string) int {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case SeverityCritical:
		return 4
	case SeverityHigh:
		return 3
	case SeverityMedium:
		return 2
	case SeverityLow:
		return 1
	default:
		return 0
	}
}

// FindingDedupKey computes the semantic identity of a finding. It deliberately
// stays empty when the report has no endpoint/parameter: guessing from prose
// would merge unrelated defects.
//
// The key is scoped by task and includes vulnclass, sorted asset ids, normalized
// endpoint, parameter, and — when supplied — the payload hash. Different payloads
// of the same parameter are therefore separate reports unless the caller omits
// the payload.
func FindingDedupKey(in RecordFindingInput) string {
	if in.TaskID <= 0 {
		return ""
	}
	vulnclass := strings.ToLower(strings.TrimSpace(in.VulnClass))
	endpoint := NormalizeFindingEndpoint(in.Endpoint)
	parameter := strings.ToLower(strings.TrimSpace(in.Parameter))
	if vulnclass == "" || (endpoint == "" && parameter == "") {
		return ""
	}
	payloadHash := strings.ToLower(strings.TrimSpace(in.PayloadHash))
	if payloadHash == "" && strings.TrimSpace(in.Payload) != "" {
		sum := sha256.Sum256([]byte(strings.TrimSpace(in.Payload)))
		payloadHash = hex.EncodeToString(sum[:])
	}
	assets := append([]int64(nil), in.AssetIDs...)
	sort.Slice(assets, func(i, j int) bool { return assets[i] < assets[j] })
	uniq := assets[:0]
	for _, id := range assets {
		if id <= 0 {
			continue
		}
		if len(uniq) == 0 || uniq[len(uniq)-1] != id {
			uniq = append(uniq, id)
		}
	}
	raw, _ := json.Marshal(struct {
		VulnClass  string  `json:"v"`
		Assets     []int64 `json:"a"`
		Endpoint   string  `json:"e"`
		Parameter  string  `json:"p"`
		PayloadHash string `json:"h"`
	}{vulnclass, uniq, endpoint, parameter, payloadHash})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// schemaQueryExecer is the subset of *sql.Conn used by startup migrations that
// need pragma checks in addition to DDL.
type schemaQueryExecer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// ensureFindingQualityColumns adds the finding-quality columns to databases
// created before they existed. SQLite has no ADD COLUMN IF NOT EXISTS, so each
// column is checked with pragma_table_info first. The unique dedup index is
// created here (not in schema.sql) because an old table does not have dedup_key
// when the schema script runs.
func ensureFindingQualityColumns(ctx context.Context, e schemaQueryExecer) error {
	cols := []struct{ name, ddl string }{
		{"endpoint", "TEXT NOT NULL DEFAULT ''"},
		{"parameter", "TEXT NOT NULL DEFAULT ''"},
		{"confidence", "TEXT NOT NULL DEFAULT 'suspected'"},
		{"evidence_type", "TEXT NOT NULL DEFAULT 'unknown'"},
		{"dedup_key", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, col := range cols {
		var n int
		if err := e.QueryRowContext(ctx,
			`SELECT count(*) FROM pragma_table_info('findings') WHERE name=?1`, col.name).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := e.ExecContext(ctx, "ALTER TABLE findings ADD COLUMN "+col.name+" "+col.ddl); err != nil {
				return fmt.Errorf("add findings.%s: %w", col.name, err)
			}
		}
	}
	if _, err := e.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_findings_dedup
ON findings(task_id, dedup_key) WHERE task_id IS NOT NULL AND dedup_key <> ''`); err != nil {
		return fmt.Errorf("create findings dedup index: %w", err)
	}
	return nil
}

// mergeFindingTx folds a duplicate report into an existing finding: evidence is
// appended, assets are unioned, severity/confidence take the stronger value, and
// new traffic is bound. The exploration node payload is kept in sync because the
// per-task findings view reads node payloads.
func mergeFindingTx(tx *sql.Tx, in RecordFindingInput, key string, findingID, nodeID int64, prepared []PreparedTrafficEvidence) (*RecordedFinding, error) {
	var (
		oldEvidence, oldAssets, oldSeverity, oldName, oldSummary string
		oldConfidence, oldEvidenceType, oldEndpoint, oldParameter string
		payloadJSON                                                string
	)
	if err := tx.QueryRow(`SELECT evidence,asset_ids,severity,name,summary,confidence,evidence_type,endpoint,parameter
FROM findings WHERE id=?1`, findingID).Scan(&oldEvidence, &oldAssets, &oldSeverity, &oldName, &oldSummary,
		&oldConfidence, &oldEvidenceType, &oldEndpoint, &oldParameter); err != nil {
		return nil, err
	}
	if err := tx.QueryRow(`SELECT payload FROM exploration_nodes WHERE id=?1`, nodeID).Scan(&payloadJSON); err != nil {
		return nil, err
	}

	evidence := mergeFindingEvidence(oldEvidence, in.Evidence)
	assets := mergeAssetIDs(oldAssets, in.AssetIDs)
	severity := oldSeverity
	if findingSeverityRank(in.Severity) > findingSeverityRank(oldSeverity) {
		severity = in.Severity
	}
	name := oldName
	if strings.TrimSpace(name) == "" {
		name = in.Name
	}
	summary := oldSummary
	if strings.TrimSpace(summary) == "" {
		summary = in.Summary
	}
	confidence := oldConfidence
	if findingConfidenceRank(in.Confidence) > findingConfidenceRank(oldConfidence) {
		confidence = NormalizeFindingConfidence(in.Confidence)
	}
	evidenceType := oldEvidenceType
	if evidenceType == "" || evidenceType == FindingEvidenceUnknown {
		evidenceType = NormalizeFindingEvidenceType(in.EvidenceType)
	}
	endpoint := oldEndpoint
	if endpoint == "" {
		endpoint = NormalizeFindingEndpoint(in.Endpoint)
	}
	parameter := oldParameter
	if parameter == "" {
		parameter = strings.TrimSpace(in.Parameter)
	}

	_, err := tx.Exec(`UPDATE findings SET evidence=?2,asset_ids=?3,severity=?4,name=?5,summary=?6,
confidence=?7,evidence_type=?8,endpoint=?9,parameter=?10,dedup_key=?11 WHERE id=?1`,
		findingID, evidence, assets, severity, name, summary, confidence, evidenceType, endpoint, parameter, key)
	if err != nil {
		return nil, err
	}

	// Keep the exploration node payload consistent with the strengthened finding.
	var payload map[string]any
	_ = json.Unmarshal([]byte(payloadJSON), &payload)
	if payload == nil {
		payload = map[string]any{}
	}
	payload["vulnclass"] = in.VulnClass
	payload["name"] = name
	payload["severity"] = severity
	payload["summary"] = summary
	payload["confidence"] = confidence
	payload["evidence_type"] = evidenceType
	payload["endpoint"] = endpoint
	payload["parameter"] = parameter
	payload["evidence"] = map[string]any{"by": in.Worker, "poc": evidence}
	rawPayload, _ := json.Marshal(payload)
	if _, err := tx.Exec(`UPDATE exploration_nodes SET payload=?2 WHERE id=?1`, nodeID, string(rawPayload)); err != nil {
		return nil, err
	}

	// Anchor newly referenced assets to the existing finding node.
	var assetIDs []int64
	if err := json.Unmarshal([]byte(assets), &assetIDs); err == nil {
		for _, aid := range assetIDs {
			if _, err := tx.Exec(`INSERT INTO exploration_anchors(node_id,asset_id) VALUES(?1,?2)
ON CONFLICT DO NOTHING`, nodeID, aid); err != nil {
				return nil, err
			}
		}
	}
	// Preserve lineage from the reporting intent even when the finding node is reused.
	if in.IntentID > 0 {
		var exists bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM exploration_edges
WHERE exploration_id=?1 AND src_id=?2 AND rel=?3 AND dst_id=?4)`,
			in.ExplorationID, in.IntentID, RelYields, nodeID).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			if _, err := tx.Exec(`INSERT INTO exploration_edges(exploration_id,src_id,rel,dst_id)
VALUES(?1,?2,?3,?4)`, in.ExplorationID, in.IntentID, RelYields, nodeID); err != nil {
				return nil, err
			}
		}
	}
	// Evidence or grading changed → mark any existing report stale.
	if evidence != oldEvidence || assets != oldAssets || severity != oldSeverity ||
		confidence != oldConfidence || evidenceType != oldEvidenceType {
		if err := bumpEvidenceVersionTx(tx, findingID); err != nil {
			return nil, err
		}
	}
	if err := AddFindingTrafficTx(tx, findingID, prepared); err != nil {
		return nil, err
	}
	traffic, err := FindingTrafficTx(tx, findingID)
	if err != nil {
		return nil, err
	}
	return &RecordedFinding{FindingID: findingID, NodeID: nodeID, Traffic: traffic, Merged: true}, nil
}

func mergeFindingEvidence(old, incoming string) string {
	incoming = strings.TrimSpace(incoming)
	if incoming == "" || strings.Contains(old, incoming) {
		return old
	}
	if strings.TrimSpace(old) == "" {
		return incoming
	}
	return old + "\n\n--- 补充证据（重复上报合并）---\n\n" + incoming
}

func mergeAssetIDs(oldJSON string, incoming []int64) string {
	var old []int64
	_ = json.Unmarshal([]byte(oldJSON), &old)
	seen := make(map[int64]bool, len(old)+len(incoming))
	out := make([]int64, 0, len(old)+len(incoming))
	for _, id := range append(old, incoming...) {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	raw, _ := json.Marshal(out)
	return string(raw)
}
