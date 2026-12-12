package server

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

// =====================================================================
// 导入指定公司 + 文件导入 10 万条(server 层):
//   - commit 接受 company_id(显式归属,校验公司存在)
//   - commit 接受 batch_key(前端分块提交并入同一导入批次,计数累加)
//   - 解析/单批上限提到 10 万,截断如实上报
// =====================================================================

func cleanupImportCompany(t *testing.T, pg *db.DB, id int64) {
	t.Cleanup(func() {
		_, _ = pg.Exec(`DELETE FROM company_scope WHERE company_id=?1`, id)
		_, _ = pg.Exec(`DELETE FROM companies WHERE id=?1`, id)
	})
}

// TestImportCommitExplicitCompany:commit 带 company_id → 资产显式归属该公司。
func TestImportCommitExplicitCompany(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)
	cleanupImportAssets(t, pg)

	stamp := time.Now().UnixNano()
	cs := pg.Companies()
	coID, _, _, _, _, err := cs.CreateCompanyWithScope(fmt.Sprintf("Import Co %d", stamp), "", nil, "test")
	if err != nil {
		t.Fatal(err)
	}
	cleanupImportCompany(t, pg, coID)

	domain := fmt.Sprintf("impco%d.example", stamp)
	records := []map[string]any{
		{"engine": "fofa", "ip": "203.0.113.95", "port": 443.0, "protocol": "https", "domain": "a." + domain, "url": "https://a." + domain + "/", "title": "A"},
	}
	body, _ := json.Marshal(map[string]any{
		"records":    records,
		"source":     map[string]any{"type": "file", "file_name": "x.csv"},
		"company_id": coID,
	})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(body)))
	if w.Code != 200 {
		t.Fatalf("import status: %d %s", w.Code, w.Body.String())
	}

	var cid *int64
	var src string
	if err := pg.QueryRow(`SELECT company_id, company_source FROM assets WHERE domain=?1 AND type='subdomain'`, "a."+domain).
		Scan(&cid, &src); err != nil {
		t.Fatalf("subdomain row missing: %v", err)
	}
	t.Cleanup(func() { _, _ = pg.Exec(`DELETE FROM assets WHERE root_domain=?1`, domain) })
	if cid == nil || *cid != coID || src != "explicit" {
		t.Fatalf("attribution=(%v,%s), want (%d,explicit)", cid, src, coID)
	}

	// geo/ip 行同样显式归属
	var ipSrc string
	var ipCid *int64
	if err := pg.QueryRow(`SELECT company_id, company_source FROM assets WHERE ip='203.0.113.95' AND type='ip'`).
		Scan(&ipCid, &ipSrc); err != nil {
		t.Fatalf("ip row missing: %v", err)
	}
	if ipCid == nil || *ipCid != coID || ipSrc != "explicit" {
		t.Fatalf("ip attribution=(%v,%s), want (%d,explicit)", ipCid, ipSrc, coID)
	}
}

// TestImportCommitUnknownCompany:不存在的 company_id → 400,不落库。
func TestImportCommitUnknownCompany(t *testing.T) {
	s, _ := importTestServer(t)
	mux := importMux(s)
	records := []map[string]any{
		{"engine": "fofa", "ip": "203.0.113.96", "port": 80.0, "protocol": "http", "domain": "noco.example", "url": "http://noco.example/"},
	}
	body, _ := json.Marshal(map[string]any{
		"records":    records,
		"source":     map[string]any{"type": "engine", "engine": "fofa"},
		"company_id": 999999999,
	})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(body)))
	if w.Code != 400 {
		t.Fatalf("unknown company status: %d %s", w.Code, w.Body.String())
	}
}

// TestImportCommitChunkedBatch:同一 batch_key 的多次提交并入一个导入批次,
// 计数累加;未知 batch_key → 400。
func TestImportCommitChunkedBatch(t *testing.T) {
	s, pg := importTestServer(t)
	mux := importMux(s)
	cleanupImportAssets(t, pg)

	stamp := time.Now().UnixNano()
	domain := fmt.Sprintf("chunk%d.example", stamp)
	commit := func(records []map[string]any, batchKey string) (batchKeyOut string, imp, upd, fail int64, code int) {
		payload := map[string]any{
			"records": records,
			"source":  map[string]any{"type": "file", "file_name": "big.csv"},
		}
		if batchKey != "" {
			payload["batch_key"] = batchKey
		}
		body, _ := json.Marshal(payload)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/import", bytes.NewReader(body)))
		if w.Code != 200 {
			return "", 0, 0, 0, w.Code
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
		return out.BatchKey, out.Imported, out.Updated, out.Failed, 200
	}

	chunk1 := []map[string]any{
		{"engine": "fofa", "ip": "203.0.113.97", "port": 80.0, "protocol": "http", "domain": "c1." + domain, "url": "http://c1." + domain + "/"},
		{"engine": "fofa", "ip": "203.0.113.98", "port": 80.0, "protocol": "http", "domain": "c2." + domain, "url": "http://c2." + domain + "/"},
	}
	chunk2 := []map[string]any{
		{"engine": "fofa", "ip": "203.0.113.99", "port": 80.0, "protocol": "http", "domain": "c3." + domain, "url": "http://c3." + domain + "/"},
	}
	t.Cleanup(func() { _, _ = pg.Exec(`DELETE FROM assets WHERE root_domain=?1`, domain) })

	key1, imp1, _, _, code := commit(chunk1, "")
	if code != 200 || key1 == "" || imp1 != 2 {
		t.Fatalf("chunk1: key=%q imported=%d code=%d", key1, imp1, code)
	}

	key2, imp2, _, _, code := commit(chunk2, key1)
	if code != 200 || key2 != key1 || imp2 != 1 {
		t.Fatalf("chunk2 must append to %q: key=%q imported=%d code=%d", key1, key2, imp2, code)
	}

	b, err := pg.Assets().GetImportBatch(key1)
	if err != nil {
		t.Fatal(err)
	}
	if b.TotalFetched != 3 || b.Imported != 3 {
		t.Fatalf("batch counters=(%d,%d), want (3,3)", b.TotalFetched, b.Imported)
	}

	// 未知 batch_key → 400
	_, _, _, _, code = commit(chunk2, "imp_nosuchbatch")
	if code != 400 {
		t.Fatalf("unknown batch_key status: %d", code)
	}
}

// TestFileParseCap100k:解析上限提到 10 万,超限截断如实上报。
// 测试里临时调小上限验证截断语义(全量 10 万行解析在单测里太重)。
func TestFileParseCap100k(t *testing.T) {
	oldCap := assetImportPreviewCap
	assetImportPreviewCap = 5
	defer func() { assetImportPreviewCap = oldCap }()

	s, _ := importTestServer(t)
	mux := importMux(s)

	csvBytes, err := os.ReadFile("../internal/assetimport/testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	// 复制数据行到 12 条(超过临时上限 5)
	lines := strings.Split(strings.TrimRight(string(csvBytes), "\r\n"), "\n")
	if len(lines) < 3 {
		t.Fatalf("unexpected testdata shape: %d lines", len(lines))
	}
	rows := append([]string{}, lines[0])
	for i := 0; i < 12; i++ {
		rows = append(rows, lines[1+i%2])
	}
	csv := []byte(strings.Join(rows, "\n"))

	var buf bytes.Buffer
	mw := newMultipartCSV(&buf, "cap.csv", csv)
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/asset-imports/file/parse", &buf)
	req.Header.Set("Content-Type", mw)
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("parse status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Records   []map[string]any `json:"records"`
		Truncated bool             `json:"truncated"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Records) != 5 || !out.Truncated {
		t.Fatalf("cap truncation: records=%d truncated=%v", len(out.Records), out.Truncated)
	}
}

// TestParseBodyCapShrinkable:解析端点 body 上限独立于 32MB(10 万行文件
// 需要更大额度);测试临时调小验证上限仍在工作。
func TestParseBodyCapShrinkable(t *testing.T) {
	oldLimit := assetImportParseBodyLimit
	assetImportParseBodyLimit = 1 << 20 // 1MB
	defer func() { assetImportParseBodyLimit = oldLimit }()

	s, _ := importTestServer(t)
	mux := importMux(s)

	csvBytes, err := os.ReadFile("../internal/assetimport/testdata/fofa_export.csv")
	if err != nil {
		t.Fatal(err)
	}
	big := append([]byte{}, csvBytes...)
	big = append(big, bytes.Repeat([]byte("filler,line\n"), 300<<10)...) // >1MB

	var buf bytes.Buffer
	mw := newMultipartCSV(&buf, "big.csv", big)
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/asset-imports/file/parse", &buf)
	req.Header.Set("Content-Type", mw)
	mux.ServeHTTP(w, req)
	if w.Code != 413 {
		t.Fatalf("parse body cap status: %d (want 413)", w.Code)
	}

	// JSON content_base64 分支同样受解析端点上限约束(不得回落到 32MB)
	b64 := make([]byte, base64.StdEncoding.EncodedLen(len(big)))
	base64.StdEncoding.Encode(b64, big)
	body := fmt.Sprintf(`{"engine_format":"fofa","container":"csv","content_base64":"%s"}`, b64)
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/asset-imports/file/parse", strings.NewReader(body)))
	if w.Code != 413 {
		t.Fatalf("json base64 parse body cap status: %d (want 413)", w.Code)
	}
}

func newMultipartCSV(buf *bytes.Buffer, name string, data []byte) string {
	mw := multipart.NewWriter(buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(data) //nolint:errcheck
	mw.Close()
	return mw.FormDataContentType()
}
