// intel_scan.go —— 敏感信息自动采集。
// 两条通道：
//  1. 流量扫描：增量读取 traffic 库的 exchanges，扫响应体；
//  2. 工具产物：recon 同步器对所有成功 job 的 data.sensitive_findings / stdout 扫一遍。
// 命中统一写 asset_intel_items（全局或按 host 归属公司），job 用 intel_ingested_jobs 幂等。
package server

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/klauspost/compress/zstd"
	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/intel"
	"github.com/Quneice/CTF-PEA/traffic"
)

const (
	settingIntelScanEnabled = "intel_scan_enabled"
	settingIntelScanCursor  = "intel_scan_cursor"

	intelScanInterval  = 10 * time.Second
	intelScanBatch     = 50
	intelScanMaxBody   = 1 << 20 // 1MB
	intelJobSyncBudget = 50      // 每轮 recon 同步最多处理的新 job 数
)

// StartIntelScan 启动流量敏感信息扫描循环；可安全重复调用。
func (s *Server) StartIntelScan() {
	if s == nil || s.m == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(intelScanInterval)
		defer ticker.Stop()
		if err := s.intelScanOnce(); err != nil {
			log.Printf("[intel-scan] 首轮扫描失败: %v", err)
		}
		for {
			var done <-chan struct{}
			if s.ctx != nil {
				done = s.ctx.Done()
			}
			select {
			case <-done:
				return
			case <-ticker.C:
				if err := s.intelScanOnce(); err != nil {
					log.Printf("[intel-scan] 扫描失败(下一拍重试): %v", err)
				}
			}
		}
	}()
}

func (s *Server) intelScanEnabled() bool {
	if s == nil || s.m == nil || s.m.pg == nil {
		return false
	}
	v, ok, err := s.m.pg.GetSetting(settingIntelScanEnabled)
	if err != nil {
		return false
	}
	if !ok {
		return true // 默认开启
	}
	return !strings.EqualFold(v, "false")
}

func (s *Server) intelScanCursor() int64 {
	if s == nil || s.m == nil || s.m.pg == nil {
		return 0
	}
	v, _, err := s.m.pg.GetSetting(settingIntelScanCursor)
	if err != nil {
		return 0
	}
	n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
	if n < 0 {
		return 0
	}
	return n
}

func (s *Server) setIntelScanCursor(n int64) error {
	if s == nil || s.m == nil || s.m.pg == nil {
		return nil
	}
	return s.m.pg.SetSetting(settingIntelScanCursor, strconv.FormatInt(n, 10))
}

type intelExchange struct {
	rowID   int64
	id      string
	url     string
	respLen int
	ts      int64
}

// intelScanOnce 扫描一批新流量。失败只返回错误供日志记录，不影响任务。
func (s *Server) intelScanOnce() error {
	if s == nil || s.m == nil || !s.intelScanEnabled() {
		return nil
	}
	tr := s.m.Traffic()
	as := s.assetStore()
	if tr == nil || as == nil {
		return nil
	}
	s.intelScanMu.Lock()
	defer s.intelScanMu.Unlock()

	cursor := s.intelScanCursor()
	initialCursor := cursor
	var maxRowID int64
	if err := tr.DB().QueryRow(`SELECT COALESCE(MAX(rowid),0) FROM exchanges`).Scan(&maxRowID); err != nil {
		return err
	}
	if maxRowID < cursor {
		cursor = 0 // 流量表被清空/重建，从头开始
	}
	rows, err := tr.DB().Query(`SELECT rowid,id,url,resp_len,ts FROM exchanges
WHERE rowid > ?1 ORDER BY rowid LIMIT ?2`, cursor, intelScanBatch)
	if err != nil {
		return err
	}
	var batch []intelExchange
	for rows.Next() {
		var e intelExchange
		if err := rows.Scan(&e.rowID, &e.id, &e.url, &e.respLen, &e.ts); err != nil {
			rows.Close()
			return err
		}
		batch = append(batch, e)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	resolver := newIntelHostResolver(as)
	for _, e := range batch {
		cursor = e.rowID
		if e.url == "" || e.respLen <= 0 || e.respLen > intelScanMaxBody {
			continue
		}
		body := s.intelResponseBody(tr, e.id)
		if body == "" || len(body) > intelScanMaxBody || looksBinary(body) {
			continue
		}
		findings := intel.Scan(body)
		if len(findings) == 0 {
			continue
		}
		collectedAt := time.Unix(e.ts, 0).UTC().Format(time.RFC3339)
		for _, f := range findings {
			f.SourceURL = e.url
			if err := s.recordIntelFinding(as, "traffic_scan", "", collectedAt, f, resolver.resolve(e.url)); err != nil {
				// 游标尚未持久化：本批下一拍重试，人工状态已被去重逻辑保护。
				return err
			}
		}
	}
	if cursor == initialCursor {
		return nil // 无新流量，不产生设置写放大
	}
	return s.setIntelScanCursor(cursor)
}

// intelResponseBody 读取响应正文；大正文溢出到 blob 时从 blob 读回完整内容，
// 避免只扫到 8KB 预览。旧版磁盘目录交换退回 traffic.Get。
func (s *Server) intelResponseBody(tr *traffic.Traffic, id string) string {
	var head string
	var body []byte
	var blob sql.NullString
	err := tr.DB().QueryRow(`SELECT resp_head,resp_body,resp_blob FROM exchange_bodies WHERE id=?1`, id).
		Scan(&head, &body, &blob)
	if err == nil {
		if blob.Valid && blob.String != "" {
			if data, _, berr := tr.BlobRange(blob.String, 0, int64(intelScanMaxBody)); berr == nil {
				return string(decodeIntelBody(head, data))
			}
		}
		return string(decodeIntelBody(head, body))
	}
	_, rawResp, gerr := tr.Get(id)
	if gerr != nil {
		return ""
	}
	h, b := splitHTTPResponse(rawResp)
	return string(decodeIntelBody(h, []byte(b)))
}

// splitHTTPResponse 切出响应头/正文。记录格式为 respHead + "\n" + body。
func splitHTTPResponse(raw string) (head, body string) {
	if i := strings.Index(raw, "\r\n\r\n"); i >= 0 {
		return raw[:i], raw[i+4:]
	}
	if i := strings.Index(raw, "\n\n"); i >= 0 {
		return raw[:i], raw[i+2:]
	}
	return "", raw
}

func httpResponseBody(raw string) string {
	_, body := splitHTTPResponse(raw)
	return body
}

// decodeIntelBody 按 Content-Encoding 解压（gzip/deflate/br/zstd）。
// go-mitmproxy 默认保留压缩字节，未注册 Decoder addon；不解析会漏掉整类响应。
func decodeIntelBody(head string, body []byte) []byte {
	if len(body) == 0 {
		return body
	}
	enc := responseContentEncoding(head)
	if enc == "" || enc == "identity" {
		return body
	}
	out := body
	parts := strings.Split(enc, ",")
	for i := len(parts) - 1; i >= 0; i-- {
		enc := strings.TrimSpace(strings.ToLower(parts[i]))
		var r io.Reader
		switch enc {
		case "gzip":
			zr, err := gzip.NewReader(bytes.NewReader(out))
			if err != nil {
				return body
			}
			defer zr.Close() //nolint:errcheck
			r = zr
		case "deflate":
			zr := flate.NewReader(bytes.NewReader(out))
			defer zr.Close() //nolint:errcheck
			r = zr
		case "br":
			r = brotli.NewReader(bytes.NewReader(out))
		case "zstd":
			zr, err := zstd.NewReader(bytes.NewReader(out))
			if err != nil {
				return body
			}
			defer zr.Close()
			r = zr
		case "", "identity":
			continue
		default:
			return body
		}
		data, err := io.ReadAll(io.LimitReader(r, intelScanMaxBody))
		if err != nil {
			return body
		}
		out = data
	}
	return out
}

func responseContentEncoding(head string) string {
	for _, line := range strings.Split(head, "\n") {
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(line[:colon]), "Content-Encoding") {
			return strings.ToLower(strings.TrimSpace(line[colon+1:]))
		}
	}
	return ""
}

func looksBinary(body string) bool {
	for i := 0; i < len(body) && i < 1024; i++ {
		if body[i] == 0 {
			return true
		}
	}
	return false
}

// ingestJobIntel 处理一次成功 job 的敏感信息；每个 job 只处理一次。
// 返回 true 表示本拍确实处理了新 job（用于限制同步器的扫描预算）。
func (s *Server) ingestJobIntel(j reconJobView) (bool, error) {
	if s == nil || s.m == nil || j.ID == "" {
		return false, nil
	}
	as := s.assetStore()
	if as == nil {
		return false, nil
	}
	done, err := as.HasIntelJob(j.ID)
	if err != nil || done {
		return false, err
	}
	findings := jobSensitiveFindings(j.Data)
	if len(findings) == 0 && strings.TrimSpace(j.Stdout) != "" {
		findings = intel.Scan(j.Stdout)
	}
	sourceURL := jobSourceURL(j.Params)
	resolver := newIntelHostResolver(as)
	var firstErr error
	for _, f := range findings {
		f.Type = intel.NormalizeType(f.Type)
		if strings.TrimSpace(f.Value) == "" {
			continue
		}
		if f.SourceURL == "" {
			f.SourceURL = sourceURL
		}
		if err := s.recordIntelFinding(as, j.ToolID, j.ID, j.CreatedAt, f, resolver.resolve(f.SourceURL)); err != nil {
			log.Printf("[intel-scan] job %s 写入失败: %v", j.ID, err)
			if firstErr == nil {
				firstErr = err
			}
		}
	}
	if firstErr != nil {
		// 不标记，下一轮同步重试，避免数据库瞬时错误丢数据。
		return false, firstErr
	}
	return true, as.MarkIntelJob(j.ID)
}

func jobSensitiveFindings(data map[string]any) []intel.Finding {
	if data == nil {
		return nil
	}
	raw, ok := data["sensitive_findings"]
	if !ok {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var out []intel.Finding
	if json.Unmarshal(b, &out) != nil {
		return nil
	}
	if len(out) > 200 {
		out = out[:200]
	}
	return out
}

func jobSourceURL(params map[string]any) string {
	for _, key := range []string{"target_url", "url", "target"} {
		v, ok := params[key].(string)
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		if u, err := url.Parse(v); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
			return v
		}
	}
	return ""
}

func hostOfURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

// intelHostAttribution 是一次 host 反查结果（公司 + 具体资产）。
type intelHostAttribution struct {
	companyID int64
	assetID   int64
}

// intelHostResolver 在同一批扫描内按 host 缓存资产归属，避免每条 finding 重查。
type intelHostResolver struct {
	as    *db.AssetStore
	cache map[string]intelHostAttribution
}

func newIntelHostResolver(as *db.AssetStore) *intelHostResolver {
	return &intelHostResolver{as: as, cache: map[string]intelHostAttribution{}}
}

func (r *intelHostResolver) resolve(sourceURL string) intelHostAttribution {
	if r == nil || r.as == nil {
		return intelHostAttribution{}
	}
	host := hostOfURL(sourceURL)
	if v, ok := r.cache[host]; ok {
		return v
	}
	c, a := r.as.ResolveHost(host)
	v := intelHostAttribution{companyID: c, assetID: a}
	r.cache[host] = v
	return v
}

// recordIntelFinding 写入一条自动提取结果。有 host 归属时按公司去重，否则全局去重。
func (s *Server) recordIntelFinding(as *db.AssetStore, source, jobID, collectedAt string, f intel.Finding, attr intelHostAttribution) error {
	if as == nil {
		return nil
	}
	attrs, _ := json.Marshal(map[string]any{
		"context": f.Context,
		"job_id":  jobID,
	})
	in := db.AssetIntelItemInput{
		CompanyID:      attr.companyID,
		IntelType:      f.Type,
		Title:          intelTypeLabel(f.Type) + " · " + maskIntelValue(f.Value),
		Value:          f.Value,
		Attributes:     string(attrs),
		Source:         source,
		SourceURL:      f.SourceURL,
		Confidence:     0.9,
		Sensitivity:    intel.Sensitivity(f.Type),
		RelatedAssetID: attr.assetID,
		Status:         "suspected",
		CollectedAt:    collectedAt,
	}
	if in.CompanyID > 0 {
		_, err := as.RecordAssetIntelItem(in)
		return err
	}
	_, err := as.RecordGlobalIntelItem(in)
	return err
}

func maskIntelValue(v string) string {
	r := []rune(strings.TrimSpace(v))
	if len(r) <= 6 {
		return "***"
	}
	if len(r) <= 10 {
		return string(r[:2]) + "***"
	}
	return string(r[:4]) + "***" + string(r[len(r)-2:])
}

func intelTypeLabel(typ string) string {
	switch typ {
	case intel.TypeAPIKey:
		return "API Key"
	case intel.TypeCloudKey:
		return "云凭据"
	case intel.TypeDBURI:
		return "数据库连接串"
	case intel.TypeAccount:
		return "账号"
	case intel.TypePhone:
		return "手机号"
	case intel.TypeEmail:
		return "邮箱"
	case intel.TypeIDCard:
		return "身份证"
	case intel.TypeBankCard:
		return "银行卡"
	case intel.TypeUserRecord:
		return "用户数据"
	case intel.TypePerson:
		return "人员信息"
	case intel.TypeCompany:
		return "公司名称"
	case intel.TypeSensitive:
		return "敏感数据"
	case intel.TypeCredential:
		return "凭据"
	case intel.TypeLead:
		return "线索"
	default:
		return "其他"
	}
}
