package server

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/assetimport"
)

// =====================================================================
// 资产导入端点(设计 §10;2026-12-04 起支持指定公司与文件导入 10 万条):
// 查询/解析 → 预览 → 确认入库 → 批次回滚。
// 红线:预览不落库;单批 cap 10 万;JSON 端点 body cap 32MB(解析端点独立
// 160MB);入库分块事务(500 条/块);导入不触发任务/扫描。
// =====================================================================

const assetImportBodyLimit = 32 << 20 // 32MB(引擎查询/commit 等 JSON 端点)
// 文件导入 10 万条的额度:解析/单批上限 10 万,文件 100MB,解析端点 body
// 独立 160MB(100MB 文件 + multipart/base64 33% 余量)。var 是为测试可调小
// 验证截断/上限语义,运行期不改。
const assetImportMaxBatch = 100000
const assetImportMaxPageSize = 100
const assetImportTxChunk = 500 // 入库分块事务:每块一次提交,取代逐写 fsync

var (
	assetImportPreviewCap     = 100000
	assetImportMaxParse       = int64(100 << 20) // 100MB
	assetImportParseBodyLimit = int64(160 << 20) // 160MB
)

func (s *Server) assetImportStore() *db.AssetStore {
	if s.m == nil || s.m.pg == nil {
		return nil
	}
	return s.m.pg.Assets()
}

// importEngineSearch POST /api/asset-imports/engines/{engine}/search
// body {query?, simple_target?, page, size, proxy?} → {total, records, truncated}
// simple_target 优先:域名/IP → 平台等价查询。预览不落库。
func (s *Server) importEngineSearch(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	engine := r.PathValue("engine")
	adapter, ok := assetimport.Get(engine)
	if !ok {
		writeErr(w, 404, "未知引擎: "+engine)
		return
	}
	var body struct {
		Query        string `json:"query"`
		SimpleTarget string `json:"simple_target"`
		Page         int    `json:"page"`
		Size         int    `json:"size"`
		Proxy        string `json:"proxy"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, assetImportBodyLimit)).Decode(&body); err != nil {
		writeErr(w, 400, "invalid JSON: "+err.Error())
		return
	}
	query := strings.TrimSpace(body.Query)
	if t := strings.TrimSpace(body.SimpleTarget); t != "" {
		q, err := assetimport.SimpleQuery(engine, t)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		query = q
	}
	page := body.Page
	if page < 1 {
		page = 1
	}
	size := body.Size
	if size < 1 {
		size = 50
	}
	if size > assetImportMaxPageSize {
		size = assetImportMaxPageSize
	}
	cred, err := engineCredentials(pg, engine)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if cred.Empty() {
		writeErr(w, 400, fmt.Sprintf("%s 尚未配置凭据(设置页填写后重试)", engine))
		return
	}
	client, err := engineClient(s.featureProxy(body.Proxy))
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}

	res, err := adapter.Search(r.Context(), s.engineBase(engine), cred, query, page, size, client)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	truncated := false
	if len(res.Records) > assetImportPreviewCap {
		res.Records = res.Records[:assetImportPreviewCap]
		truncated = true
	}
	s.markPreexisting(res.Records)
	writeJSON(w, 200, map[string]any{
		"total": res.Total, "records": res.Records, "truncated": truncated,
	})
}

// markPreexisting 就地为预览记录打「库内已存在」标记(URL/域名/IP 唯一键)。
func (s *Server) markPreexisting(records []assetimport.EngineRecord) {
	as := s.assetImportStore()
	if as == nil || len(records) == 0 {
		return
	}
	var urls, domains, ips []string
	for _, r := range records {
		if r.URL != "" {
			urls = append(urls, normalizeURLKey(r.URL))
		}
		if r.Domain != "" {
			domains = append(domains, strings.ToLower(r.Domain))
		}
		if r.IP != "" {
			ips = append(ips, r.IP)
		}
	}
	urlSet, _ := as.ExistingURLs(urls)
	domSet, _ := as.ExistingDomains(domains)
	ipSet, _ := as.ExistingIPs(ips)
	// 非 HTTP 记录(ip,port,service)按服务唯一键比对(终审 Important#7)
	var svcKeys [][4]string
	for _, r := range records {
		if isHTTPRecord(&r) || r.Port == 0 {
			continue
		}
		svcKeys = append(svcKeys, [4]string{strings.ToLower(r.Domain), r.IP, strconv.Itoa(r.Port), serviceNameOf(&r)})
	}
	svcSet, _ := as.ExistingServiceKeys(svcKeys)
	for i := range records {
		r := &records[i]
		if r.URL != "" && urlSet[normalizeURLKey(r.URL)] {
			r.Preexisting = true
			continue
		}
		if r.Domain != "" && domSet[strings.ToLower(r.Domain)] {
			r.Preexisting = true
			continue
		}
		if r.IP != "" && ipSet[r.IP] {
			r.Preexisting = true
			continue
		}
		if !isHTTPRecord(r) && r.Port > 0 && svcSet[[4]string{strings.ToLower(r.Domain), r.IP, strconv.Itoa(r.Port), serviceNameOf(r)}] {
			r.Preexisting = true
		}
	}
}

// isHTTPRecord 判定预览记录是否为 HTTP 服务(与 ExpandRecord 的探测事实规则一致)。
func isHTTPRecord(r *assetimport.EngineRecord) bool {
	if r.Protocol == "http" || r.Protocol == "https" {
		return true
	}
	return r.StatusCode > 0 || (r.Server != "" && r.URL != "") || (r.Title != "" && r.URL != "")
}

// serviceNameOf 与 ExpandRecord 的 other 行命名一致:protocol,空则 "tcp"。
func serviceNameOf(r *assetimport.EngineRecord) string {
	if r.Protocol != "" {
		return r.Protocol
	}
	return "tcp"
}

// normalizeURLKey 与 UpsertHTTPService 的 normalizeURL 同规则(小写 scheme/host,
// 根路径去尾斜杠),保证预览标记与入库唯一键一致。
func normalizeURLKey(raw string) string {
	if raw == "" {
		return ""
	}
	s := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasSuffix(s, ":80/") {
		s = strings.TrimSuffix(s, ":80/")
	}
	if strings.HasSuffix(s, ":443/") {
		s = strings.TrimSuffix(s, ":443/")
	}
	s = strings.TrimSuffix(s, "/")
	return s
}

// importFileParse POST /api/asset-imports/file/parse
// multipart(file=…) 或 JSON {engine_format?, container?, content_base64}。
func (s *Server) importFileParse(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	var data []byte
	var engineFormat, container string
	r.Body = http.MaxBytesReader(w, r.Body, assetImportParseBodyLimit)
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		// 终审 Important#5:multipart 分支同样要 body cap,否则超大上传会先
		// 落满临时文件才被后面的 LimitReader 拦住
		var tooLarge *http.MaxBytesError
		if err := r.ParseMultipartForm(assetImportMaxParse); err != nil {
			if errors.As(err, &tooLarge) {
				writeErr(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("请求正文过大(上限 %dMB)", assetImportParseBodyLimit>>20))
				return
			}
			writeErr(w, 400, "multipart 解析失败: "+err.Error())
			return
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			writeErr(w, 400, "缺少 file 字段")
			return
		}
		defer file.Close()
		data, err = io.ReadAll(io.LimitReader(file, assetImportMaxParse+1))
		if err != nil {
			writeErr(w, 400, "文件读取失败: "+err.Error())
			return
		}
		engineFormat = strings.TrimSpace(r.FormValue("engine_format"))
		container = strings.TrimSpace(r.FormValue("container"))
	} else {
		var body struct {
			EngineFormat  string `json:"engine_format"`
			Container     string `json:"container"`
			ContentBase64 string `json:"content_base64"`
		}
		// base64 路径与 multipart 同额度:解析端点独立上限,不回落 32MB
		// (r.Body 已在入口被 160MB MaxBytesReader 包过,此处内层重复包裹取更严者)
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, assetImportParseBodyLimit)).Decode(&body); err != nil {
			var tooLarge *http.MaxBytesError
			if isMaxBytes(err, &tooLarge) {
				writeErr(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("请求正文过大(上限 %dMB)", assetImportParseBodyLimit>>20))
				return
			}
			writeErr(w, 400, "invalid JSON: "+err.Error())
			return
		}
		engineFormat, container = strings.TrimSpace(body.EngineFormat), strings.TrimSpace(body.Container)
		var err error
		data, err = base64.StdEncoding.DecodeString(body.ContentBase64)
		if err != nil {
			writeErr(w, 400, "content_base64 解码失败: "+err.Error())
			return
		}
	}
	if int64(len(data)) > assetImportMaxParse {
		writeErr(w, 400, fmt.Sprintf("文件超过 %dMB 上限", assetImportMaxParse>>20))
		return
	}

	var (
		records   []assetimport.EngineRecord
		format    assetimport.DetectedFormat
		truncated bool
		err       error
	)
	if engineFormat != "" && container != "" {
		format = assetimport.DetectedFormat{Engine: engineFormat, Container: container}
		records, truncated, err = assetimport.ParseFileAs(data, format)
	} else {
		records, format, truncated, err = assetimport.ParseFile(data)
	}
	if err != nil {
		writeJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	// 终审 Important#6:解析层超 1000 条的裁剪必须如实上报,不得硬编码 false
	if len(records) > assetImportPreviewCap {
		records = records[:assetImportPreviewCap]
		truncated = true
	}
	s.markPreexisting(records)
	writeJSON(w, 200, map[string]any{
		"records":         records,
		"detected_format": format,
		"truncated":       truncated,
		"warnings":        []string{},
	})
}

// importCommit POST /api/asset-imports/import — 预览确认后的批量入库。
// 分块提交:请求带 batch_key 时并入既有导入批次(计数累加),不带则新建;
// 10 万级导入由前端按块(2000 条)顺序提交。company_id 非空时全部资产
// 显式归属该公司(校验公司存在)。
func (s *Server) importCommit(w http.ResponseWriter, r *http.Request) {
	pg := s.m.pg
	if pg == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	as := s.assetImportStore()
	if as == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	var body struct {
		Records []assetimport.EngineRecord `json:"records"`
		Source  struct {
			Type     string `json:"type"`
			Engine   string `json:"engine"`
			Query    string `json:"query"`
			FileName string `json:"file_name"`
		} `json:"source"`
		TaskID    int64  `json:"task_id"`
		CompanyID *int64 `json:"company_id"`
		BatchKey  string `json:"batch_key"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, assetImportBodyLimit)).Decode(&body); err != nil {
		var tooLarge *http.MaxBytesError
		if isMaxBytes(err, &tooLarge) {
			writeErr(w, http.StatusRequestEntityTooLarge, "请求正文过大(上限 32MB)")
			return
		}
		writeErr(w, 400, "invalid JSON: "+err.Error())
		return
	}
	if len(body.Records) == 0 {
		writeErr(w, 400, "records 不能为空")
		return
	}
	if len(body.Records) > assetImportMaxBatch {
		writeErr(w, 400, fmt.Sprintf("单批导入上限 %d 条,收到 %d 条", assetImportMaxBatch, len(body.Records)))
		return
	}
	if body.Source.Type == "" {
		body.Source.Type = "engine"
	}
	if body.Source.Type != "engine" && body.Source.Type != "file" {
		writeErr(w, 400, "source.type 只接受 engine|file")
		return
	}
	// 显式公司校验:不存在时直接拒绝,不让 10 万条落成无归属资产
	// (GetCompany 对缺失返回 nil,nil)
	if body.CompanyID != nil {
		co, err := as.Companies().GetCompany(*body.CompanyID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if co == nil {
			writeErr(w, 400, fmt.Sprintf("目标公司不存在(id=%d)", *body.CompanyID))
			return
		}
	}

	// 批次:batch_key 提供则并入既有批次(分块提交),否则新建
	batchKey := strings.TrimSpace(body.BatchKey)
	newBatch := batchKey == ""
	if newBatch {
		// 批次名:引擎+查询摘要 / 文件名
		name := body.Source.Query
		if body.Source.Type == "file" {
			name = body.Source.FileName
		} else if body.Source.Engine != "" {
			name = strings.ToUpper(body.Source.Engine) + " " + body.Source.Query
		}
		if name == "" {
			name = time.Now().Format("2006-01-02 15:04:05")
		}
		batchKey = fmt.Sprintf("imp_%s_%06d", time.Now().UTC().Format("20060102150405"), rand.Intn(1000000))
		if _, err := as.CreateImportBatch(db.ImportBatch{
			BatchKey: batchKey, Name: name, SourceType: body.Source.Type,
			Engine: body.Source.Engine, Query: body.Source.Query, FileName: body.Source.FileName,
		}); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
	} else if _, err := as.GetImportBatch(batchKey); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 400, "未知导入批次: "+batchKey)
		} else {
			writeErr(w, 500, err.Error())
		}
		return
	}

	// 预判 imported/updated:唯一键已存在 → updated
	var urls, domains, ips []string
	for _, rec := range body.Records {
		if rec.URL != "" {
			urls = append(urls, normalizeURLKey(rec.URL))
		}
		if rec.Domain != "" {
			domains = append(domains, strings.ToLower(rec.Domain))
		}
		if rec.IP != "" {
			ips = append(ips, rec.IP)
		}
	}
	urlSet, _ := as.ExistingURLs(urls)
	domSet, _ := as.ExistingDomains(domains)
	ipSet, _ := as.ExistingIPs(ips)
	var svcKeys [][4]string
	for _, rec := range body.Records {
		if isHTTPRecord(&rec) || rec.Port == 0 {
			continue
		}
		svcKeys = append(svcKeys, [4]string{strings.ToLower(rec.Domain), rec.IP, strconv.Itoa(rec.Port), serviceNameOf(&rec)})
	}
	svcSet, _ := as.ExistingServiceKeys(svcKeys)

	var imported, updated, failed int64
	var errs []string
	// 分块事务:每 assetImportTxChunk 条一次提交。块内单条写失败只计该条
	// failed(SQLite 语句级错误不毒化事务);事务级失败整块计 failed。
	for start := 0; start < len(body.Records); start += assetImportTxChunk {
		end := start + assetImportTxChunk
		if end > len(body.Records) {
			end = len(body.Records)
		}
		chunk := body.Records[start:end]
		var cImp, cUpd, cFail int64
		var cErrs []string
		txErr := as.RunInTx(func(scoped *db.AssetStore) error {
			for _, rec := range chunk {
				wasExisting := false
				if rec.URL != "" && urlSet[normalizeURLKey(rec.URL)] {
					wasExisting = true
				} else if rec.Domain != "" && domSet[strings.ToLower(rec.Domain)] {
					wasExisting = true
				} else if rec.IP != "" && ipSet[rec.IP] {
					wasExisting = true
				} else if !isHTTPRecord(&rec) && rec.Port > 0 && svcSet[[4]string{strings.ToLower(rec.Domain), rec.IP, strconv.Itoa(rec.Port), serviceNameOf(&rec)}] {
					wasExisting = true
				}
				assetimport.NormalizeRecord(&rec)
				writes := assetimport.ExpandRecord(rec, body.TaskID, batchKey, body.Source.Type,
					map[string]any{"engine": rec.Engine, "query": body.Source.Query, "file": body.Source.FileName},
					body.CompanyID)
				if len(writes) == 0 {
					cFail++
					if len(cErrs) < 20 {
						cErrs = append(cErrs, fmt.Sprintf("记录 %s:%d 无有效字段,跳过", rec.IP, rec.Port))
					}
					continue
				}
				// 单条记录的多行写入用 savepoint 包住:后续写入失败时回滚该记录,
				// 不留下「root/subdomain 已建、服务写入失败」的半套资产。
				err := scoped.RunInSavepoint(func(recStore *db.AssetStore) error {
					for _, write := range writes {
						if _, err := commitAssetWrite(recStore, write); err != nil {
							return err
						}
					}
					return nil
				})
				if err != nil {
					cFail++
					if len(cErrs) < 20 {
						cErrs = append(cErrs, err.Error())
					}
					continue
				}
				if wasExisting {
					cUpd++
				} else {
					cImp++
				}
			}
			return nil
		})
		if txErr != nil {
			failed += int64(len(chunk))
			if len(errs) < 20 {
				errs = append(errs, txErr.Error())
			}
			continue
		}
		imported += cImp
		updated += cUpd
		failed += cFail
		errs = append(errs, cErrs...)
		if len(errs) > 20 {
			errs = errs[:20]
		}
	}
	var finishErr error
	if newBatch {
		finishErr = as.FinishImportBatch(batchKey, int64(len(body.Records)), imported, updated, failed)
	} else {
		finishErr = as.AddImportBatchCounters(batchKey, int64(len(body.Records)), imported, updated, failed)
	}
	if finishErr != nil {
		writeErr(w, 500, finishErr.Error())
		return
	}
	// 大批导入会显著改变表/索引分布,刷新统计信息,避免后续 upsert 退化。
	if err := as.Analyze(); err != nil {
		log.Printf("[asset-import] analyze: %v", err)
	}
	writeJSON(w, 200, map[string]any{
		"batch_key": batchKey, "imported": imported, "updated": updated,
		"failed": failed, "errors": errs,
	})
}

// commitAssetWrite 按 Kind 执行对应 upsert。
func commitAssetWrite(as *db.AssetStore, w assetimport.AssetWrite) (int64, error) {
	switch w.Kind {
	case "root_domain":
		return as.UpsertRootDomain(w.RootDomain)
	case "subdomain":
		return as.UpsertSubdomain(w.Subdomain)
	case "http":
		return as.UpsertHTTPService(w.HTTP)
	case "other":
		return as.UpsertOtherService(w.Other)
	case "ip":
		return as.UpsertIP(w.IPReq)
	default:
		return 0, fmt.Errorf("未知写入类型: %s", w.Kind)
	}
}

// importBatches GET /api/asset-imports/batches
func (s *Server) importBatches(w http.ResponseWriter, r *http.Request) {
	as := s.assetImportStore()
	if as == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	batches, err := as.ListImportBatches(limit)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, batches)
}

// importBatchRollback DELETE /api/asset-imports/batches/{batch_key}
func (s *Server) importBatchRollback(w http.ResponseWriter, r *http.Request) {
	as := s.assetImportStore()
	if as == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	batchKey := r.PathValue("batch_key")
	deleted, skipped, err := as.RollbackImportBatch(batchKey)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"deleted": deleted, "skipped": skipped})
}

// patchAssetAnnotation PATCH /api/assets/{id} — 只放行人工标注字段。
func (s *Server) patchAssetAnnotation(w http.ResponseWriter, r *http.Request) {
	as := s.assetImportStore()
	if as == nil {
		writeErr(w, 503, "database unavailable")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, 400, "invalid id")
		return
	}
	var body struct {
		Note        *string   `json:"note"`
		Tags        *[]string `json:"tags"`
		Importance  *string   `json:"importance"`
		AssetStatus *string   `json:"asset_status"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&body); err != nil {
		var tooLarge *http.MaxBytesError
		if isMaxBytes(err, &tooLarge) {
			writeErr(w, http.StatusRequestEntityTooLarge, "请求正文过大")
			return
		}
		writeErr(w, 400, "invalid JSON: "+err.Error())
		return
	}
	ann := db.AssetAnnotation{Note: body.Note, Importance: body.Importance, AssetStatus: body.AssetStatus}
	if body.Tags != nil {
		ann.Tags = *body.Tags
	}
	if err := as.UpdateAssetAnnotation(id, ann); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	// 存在性校验:更新 0 行 = 资产不存在
	got, err := as.GetByIDs([]int64{id})
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if len(got) == 0 {
		writeErr(w, http.StatusNotFound, "asset not found")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func isMaxBytes(err error, target **http.MaxBytesError) bool {
	var e *http.MaxBytesError
	if errors.As(err, &e) {
		*target = e
		return true
	}
	return false
}
