package server

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func importTestServer(t *testing.T) (*Server, *db.DB) {
	t.Helper()
	dsn, _, err := db.DSN()
	if err != nil {
		t.Fatal(err)
	}
	pg, err := db.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pg.Close() })
	s := &Server{m: &Manager{pg: pg}}
	return s, pg
}

func importMux(s *Server) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/asset-imports/engines/{engine}/search", s.importEngineSearch)
	mux.HandleFunc("POST /api/asset-imports/file/parse", s.importFileParse)
	mux.HandleFunc("POST /api/asset-imports/import", s.importCommit)
	mux.HandleFunc("GET /api/asset-imports/batches", s.importBatches)
	mux.HandleFunc("DELETE /api/asset-imports/batches/{batch_key}", s.importBatchRollback)
	mux.HandleFunc("PATCH /api/assets/{id}", s.patchAssetAnnotation)
	return mux
}

func cleanupImportAssets(t *testing.T, pg *db.DB) {
	t.Helper()
	t.Cleanup(func() {
		_, _ = pg.Exec(`DELETE FROM assets WHERE root_domain IN ('impsearch.io','impimport.io') OR ip IN ('203.0.113.90','203.0.113.91','203.0.113.92','203.0.113.93')`)
		_, _ = pg.Exec(`DELETE FROM asset_import_batches WHERE batch_key LIKE 'imp_%'`)
	})
}

func fofaSearchBody(id string) string {
	return `{"error":false,"errmsg":"","size":90,"results":[["www.` + id + `.io","203.0.113.90","443","https","` + id + `.io","https://www.` + id + `.io/","Imp Title","nginx","","","","中国","杭州","AS4134","CHINANET","","","","2026-11-30 09:00:00"]]}`
}

// TestEngineSearchEndpoint: mock engine → normalized preview records with
// preexisting marks; no rows are written to the assets table.
func TestEngineSearchEndpoint(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)
	cleanupImportAssets(t, pg)

	s.putSearchEngines(httptest.NewRecorder(), httptest.NewRequest("PUT", "/x",
		strings.NewReader(`{"fofa":{"email":"ops@example.com","key":"search-key-vv11"}}`)))

	var calls atomic.Int32
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Write([]byte(fofaSearchBody("impsearch"))) //nolint:errcheck
	}))
	defer mock.Close()
	s.searchEngineBases = map[string]string{"fofa": mock.URL}

	// one matching asset already in the library (same URL)
	assets := pg.Assets()
	if _, err := assets.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: "https://www.impsearch.io/"}); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest("POST", "/api/asset-imports/engines/fofa/search", strings.NewReader(`{"query":"domain=\"impsearch.io\"","page":1,"size":100}`))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("search status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Total     int64                  `json:"total"`
		Records   []map[string]any       `json:"records"`
		Truncated bool                   `json:"truncated"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Total != 90 || len(out.Records) != 1 {
		t.Fatalf("search result: %+v", out)
	}
	if out.Truncated {
		t.Fatalf("total > page size must not be reported as preview truncation: %+v", out)
	}
	if out.Records[0]["preexisting"] != true {
		t.Fatalf("preexisting flag missing: %v", out.Records[0])
	}
	if out.Records[0]["engine"] != "fofa" || out.Records[0]["ip"] != "203.0.113.90" {
		t.Fatalf("record fields: %v", out.Records[0])
	}
	// preview must not write
	var n int
	if err := pg.QueryRow(`SELECT count(*) FROM assets WHERE root_domain='impsearch.io' AND created_by_batch<>''`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("search must not write assets: %d", n)
	}
}

// TestEngineSearchTruncatedOnlyWhenPreviewCapped: truncated=true only when the
// preview cap actually drops records returned by the adapter.
func TestEngineSearchTruncatedOnlyWhenPreviewCapped(t *testing.T) {
	oldCap := assetImportPreviewCap
	assetImportPreviewCap = 1
	defer func() { assetImportPreviewCap = oldCap }()

	s, pg := importTestServer(t)
	mux := importMux(s)
	s.putSearchEngines(httptest.NewRecorder(), httptest.NewRequest("PUT", "/x",
		strings.NewReader(`{"fofa":{"email":"ops@example.com","key":"search-key-vv11"}}`)))

	const twoRows = `{"error":false,"errmsg":"","size":2,"results":[` +
		`["a.impcap.io","203.0.113.80","80","http","impcap.io","http://a.impcap.io/","A","nginx","","","","","","","","",""],` +
		`["b.impcap.io","203.0.113.81","80","http","impcap.io","http://b.impcap.io/","B","nginx","","","","","","","","",""]]}`
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(twoRows)) //nolint:errcheck
	}))
	defer mock.Close()
	s.searchEngineBases = map[string]string{"fofa": mock.URL}

	req := httptest.NewRequest("POST", "/api/asset-imports/engines/fofa/search", strings.NewReader(`{"query":"domain=\"impcap.io\"","page":1,"size":100}`))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("search status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Total     int64            `json:"total"`
		Records   []map[string]any `json:"records"`
		Truncated bool             `json:"truncated"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Total != 2 || len(out.Records) != 1 || !out.Truncated {
		t.Fatalf("cap truncation: total=%d records=%d truncated=%v", out.Total, len(out.Records), out.Truncated)
	}
	_ = pg
}

// TestImportEndpointRollback: import → counts → rollback deletes only the
// freshly created, untouched rows; task-claimed rows survive as skipped.
func TestImportEndpointRollback(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)
	cleanupImportAssets(t, pg)

	assets := pg.Assets()
	// one pre-existing asset to be "updated" not "imported"
	if _, err := assets.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: "https://www.impimport.io/"}); err != nil {
		t.Fatal(err)
	}

	records := []map[string]any{
		{"engine": "fofa", "ip": "203.0.113.91", "port": 443.0, "protocol": "https", "domain": "a.impimport.io", "url": "https://a.impimport.io/", "title": "A"},
		{"engine": "fofa", "ip": "203.0.113.92", "port": 80.0, "protocol": "http", "domain": "b.impimport.io", "url": "http://b.impimport.io/", "title": "B"},
		{"engine": "fofa", "ip": "203.0.113.90", "port": 443.0, "protocol": "https", "domain": "www.impimport.io", "url": "https://www.impimport.io/", "title": "Existing"},
	}
	body, _ := json.Marshal(map[string]any{
		"records": records,
		"source":  map[string]any{"type": "engine", "engine": "fofa", "query": `domain="impimport.io"`},
	})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(body)))
	if w.Code != 200 {
		t.Fatalf("import status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		BatchKey string `json:"batch_key"`
		Imported int64  `json:"imported"`
		Updated  int64  `json:"updated"`
		Failed   int64  `json:"failed"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.BatchKey == "" || out.Imported != 2 || out.Updated != 1 || out.Failed != 0 {
		t.Fatalf("import stats: %+v (%s)", out, w.Body.String())
	}

	// batches list shows it
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/asset-imports/batches", nil))
	if !strings.Contains(w.Body.String(), out.BatchKey) {
		t.Fatalf("batch not listed: %s", w.Body.String())
	}

	// claim a batch-created row (a.impimport.io subdomain, record_type='A') by a
	// task → rollback must skip it. Note the root_domain row is NOT batch-created:
	// the test's initial UpsertHTTPService side effect created it before the import.
	task, err := pg.CreateTask("imp rollback", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer pg.DeleteTask(task.ID)
	if _, err := assets.UpsertSubdomain(db.UpsertSubdomainReq{Domain: "a.impimport.io", RecordType: "A", TaskID: task.ID}); err != nil {
		t.Fatal(err)
	}

	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("DELETE", "/api/asset-imports/batches/"+out.BatchKey, nil))
	if w.Code != 200 {
		t.Fatalf("rollback status: %d %s", w.Code, w.Body.String())
	}
	var rb struct {
		Deleted int64 `json:"deleted"`
		Skipped int64 `json:"skipped"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &rb)
	// the task-claimed batch-created row must survive as skipped
	if rb.Deleted < 1 || rb.Skipped < 1 {
		t.Fatalf("rollback stats: %+v (%s)", rb, w.Body.String())
	}
	var n int
	if err := pg.QueryRow(`SELECT count(*) FROM assets WHERE domain='a.impimport.io' AND type='subdomain' AND task_ids<>'[]'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("task-claimed row must survive: %d", n)
	}
}

// TestImportCap100k(原 TestImportCap2000,上限已提至 10 万): over-cap records rejected.
func TestImportCap100k(t *testing.T) {
	s, _ := importTestServer(t)
	mux := importMux(s)
	records := make([]map[string]any, 100001)
	for i := range records {
		records[i] = map[string]any{"engine": "fofa", "ip": "1.2.3.4", "port": 80.0, "protocol": "http"}
	}
	body, _ := json.Marshal(map[string]any{"records": records, "source": map[string]any{"type": "engine", "engine": "fofa"}})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(body)))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("cap status: %d", w.Code)
	}
}

// TestFileParseEndpoint: multipart CSV upload → parsed records.
func TestFileParseEndpoint(t *testing.T) {
	s, _ := importTestServer(t)
	mux := importMux(s)

	csvBytes, err := os.ReadFile("../internal/assetimport/testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", "fofa_export.csv")
	fw.Write(csvBytes) //nolint:errcheck
	mw.Close()

	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/asset-imports/file/parse", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("parse status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Records []map[string]any `json:"records"`
		Format  map[string]any   `json:"detected_format"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Format["engine"] != "fofa" || out.Format["container"] != "csv" {
		t.Fatalf("format: %v", out.Format)
	}
	if len(out.Records) != 2 || out.Records[0]["ip"] != "203.0.113.50" {
		t.Fatalf("records: %+v", out.Records)
	}
}

// TestPatchAssetAnnotation: whitelist fields, enum validation, 404 on missing.
func TestPatchAssetAnnotation(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)

	id, err := pg.Assets().UpsertRootDomain(db.UpsertRootDomainReq{Domain: "patchme.io"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pg.Exec(`DELETE FROM assets WHERE domain='patchme.io'`) })

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("PATCH", "/api/assets/"+itoa64(id),
		strings.NewReader(`{"note":"mine","tags":["t1"],"importance":"high","asset_status":"alive"}`)))
	if w.Code != 200 {
		t.Fatalf("patch status: %d %s", w.Code, w.Body.String())
	}
	got, _ := pg.Assets().GetByIDs([]int64{id})
	if got[0].Note != "mine" || got[0].Importance != "high" || got[0].AssetStatus != "alive" || len(got[0].Tags) != 1 {
		t.Fatalf("patch result: %+v", got[0])
	}

	// identity fields unreachable: unknown keys ignored, enum invalid rejected
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("PATCH", "/api/assets/"+itoa64(id),
		strings.NewReader(`{"type":"ip","importance":"urgent"}`)))
	if w.Code != 400 {
		t.Fatalf("invalid enum must 400: %d", w.Code)
	}
	// empty-string clears
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("PATCH", "/api/assets/"+itoa64(id),
		strings.NewReader(`{"importance":"","asset_status":""}`)))
	if w.Code != 200 {
		t.Fatalf("clear status: %d", w.Code)
	}
	// missing asset 404
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("PATCH", "/api/assets/999999999", strings.NewReader(`{"note":"x"}`)))
	if w.Code != 404 {
		t.Fatalf("missing must 404: %d", w.Code)
	}
}

// TestAssetImportsBodyCap: >32MB body → 413.
func TestAssetImportsBodyCap(t *testing.T) {
	s, _ := importTestServer(t)
	mux := importMux(s)
	payload := append([]byte(`{"records":[{"engine":"fofa","note":"`), bytes.Repeat([]byte("a"), 33<<20)...)
	payload = append(payload, []byte(`"}]}`)...)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(payload)))
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("cap status: %d", w.Code)
	}
}

func itoa64(n int64) string {
	return strconv.FormatInt(n, 10)
}

// TestFileParseMultipartCap(终审 Important#5):multipart 分支也要 body cap,
// 否则超大上传会先落满临时文件才被 LimitReader 拦住。解析端点上限已独立
// 提到 160MB(文件 10 万行需要),测试临时调小验证上限机制仍生效。
func TestFileParseMultipartCap(t *testing.T) {
	s, _ := importTestServer(t)
	mux := importMux(s)

	oldLimit := assetImportParseBodyLimit
	assetImportParseBodyLimit = 8 << 20 // 8MB
	defer func() { assetImportParseBodyLimit = oldLimit }()

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", "huge.csv")
	chunk := bytes.Repeat([]byte("a"), 1<<20)
	for i := 0; i < 9; i++ {
		fw.Write(chunk) //nolint:errcheck
	}
	mw.Close()

	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/asset-imports/file/parse", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusRequestEntityTooLarge && w.Code != http.StatusBadRequest {
		t.Fatalf("multipart cap status: %d (want 413/400)", w.Code)
	}
}

// TestPatchAssetAnnotationEmptyBody(终审 Minor#13):空 PATCH 体应得 400 文案,
// 而不是拼出 `UPDATE assets SET  WHERE id=?` 的原始 SQL 错误。
func TestPatchAssetAnnotationEmptyBody(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)
	id, err := pg.Assets().UpsertRootDomain(db.UpsertRootDomainReq{Domain: "emptypatch.io"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pg.Exec(`DELETE FROM assets WHERE domain='emptypatch.io'`) })

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("PATCH", "/api/assets/"+itoa64(id), strings.NewReader(`{}`)))
	if w.Code != 400 {
		t.Fatalf("empty patch status: %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "SQL logic error") {
		t.Fatalf("raw SQL error leaked: %s", w.Body.String())
	}
}
