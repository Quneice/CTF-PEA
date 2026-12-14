package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/traffic"
)


func ensureTestTraffic(t *testing.T, s *Server) *traffic.Traffic {
	t.Helper()
	if tr := s.m.Traffic(); tr != nil {
		return tr
	}
	tr, err := traffic.Open(t.TempDir(), "127.0.0.1:0")
	if err != nil {
		t.Fatalf("open traffic: %v", err)
	}
	s.m.traffic = tr
	t.Cleanup(func() { _ = tr.Close() })
	return tr
}

func TestHTTPResponseBody(t *testing.T) {
	raw := "HTTP 200\nContent-Type: application/json\n\n{\"phone\":\"13812345678\"}"
	if got := httpResponseBody(raw); got != `{"phone":"13812345678"}` {
		t.Fatalf("body = %q", got)
	}
	if got := httpResponseBody("no separator"); got != "no separator" {
		t.Fatalf("fallback = %q", got)
	}
}

func TestReconSyncIngestsJobIntelOnce(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	cid, _, err := s.m.pg.Companies().UpsertCompany("Acme", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.assetStore().UpsertHTTPService(db.UpsertHTTPServiceReq{
		URL: "https://acme.test/", CompanyID: &cid,
	}); err != nil {
		t.Fatal(err)
	}
	_, assetID := s.assetStore().ResolveHost("acme.test")
	jobs := []map[string]any{
		{
			"id": "intel-j1", "tool_id": "pentest.scan.jsfinder", "status": "success",
			"params": map[string]any{"target_url": "https://acme.test/"},
			"data": map[string]any{"sensitive_findings": []any{
				map[string]any{"type": "api_key", "value": "sk_live_1234567890abcdef", "context": "cfg"},
			}},
			"created_at": "2026-12-13T10:00:00Z",
		},
		{
			"id": "intel-j2", "tool_id": "web.sqlmap", "status": "success",
			"params":     map[string]any{"url": "https://acme.test/item?id=1"},
			"data":       map[string]any{},
			"stdout":     "dumped user phone 13812345678\n",
			"created_at": "2026-12-13T10:01:00Z",
		},
	}
	upstream := reconFakeSidecar(t, jobs, http.StatusOK)
	defer upstream.Close()
	if err := s.SetPentestTools(upstream.URL, "admin-tok", "mcp-tok"); err != nil {
		t.Fatal(err)
	}
	if err := s.reconSyncOnce(); err != nil {
		t.Fatal(err)
	}
	as := s.assetStore()
	rows, err := as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("want 2 intel rows, got %d: %#v", len(rows), rows)
	}
	// 找到手机号并确认；后续同步不得覆盖人工状态。
	var phoneID int64
	for _, r := range rows {
		if r["intel_type"] == "phone" {
			phoneID = int64Value(r["id"])
		}
		if r["intel_type"] == "api_key" {
			if got := int64Value(r["company_id"]); got != cid {
				t.Fatalf("company attribution = %d, want %d", got, cid)
			}
			if got := int64Value(r["related_asset_id"]); got != assetID {
				t.Fatalf("asset attribution = %d, want %d", got, assetID)
			}
		}
	}
	if phoneID == 0 {
		t.Fatalf("phone row missing: %#v", rows)
	}
	if err := as.UpdateAssetIntelItemStatus(phoneID, "confirmed"); err != nil {
		t.Fatal(err)
	}
	if err := s.reconSyncOnce(); err != nil {
		t.Fatal(err)
	}
	rows, err = as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("second sync duplicated rows: %#v", rows)
	}
	for _, r := range rows {
		if r["intel_type"] == "phone" && r["status"] != "confirmed" {
			t.Fatalf("manual status overwritten: %#v", r)
		}
	}
}

func TestIntelScanOnceTraffic(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	tr := ensureTestTraffic(t, s)
	body := `{"apiKey":"sk_live_1234567890abcdef","tel":"13812345678"}`
	ts := time.Now().Unix()
	if _, err := tr.DB().Exec(`INSERT INTO exchanges(id,ts,host,method,url_template,url,status,content_type,req_len,resp_len,path)
VALUES('intel-t1',?,'acme.test','GET','/api','https://acme.test/api',200,'application/json',0,?,'')`, ts, len(body)); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.DB().Exec(`INSERT INTO exchange_bodies(id,req_head,req_body,resp_head,resp_body)
VALUES('intel-t1','','',?,?)`, "HTTP 200\nContent-Type: application/json\n", []byte(body)); err != nil {
		t.Fatal(err)
	}
	if err := s.intelScanOnce(); err != nil {
		t.Fatal(err)
	}
	as := s.assetStore()
	rows, err := as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{Query: "traffic_scan", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("want 2 traffic findings, got %d: %#v", len(rows), rows)
	}
	// Cursor advanced: second pass finds nothing new.
	if err := s.intelScanOnce(); err != nil {
		t.Fatal(err)
	}
	rows, _ = as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{Query: "traffic_scan", Limit: 50})
	if len(rows) != 2 {
		t.Fatalf("second pass duplicated: %#v", rows)
	}
}

func TestListAndPatchIntelHandlers(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	as := s.assetStore()
	id, err := as.RecordGlobalIntelItem(db.AssetIntelItemInput{
		IntelType: "email", Title: "邮箱", Value: "security@acme.cn", Source: "test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := as.RecordGlobalIntelItem(db.AssetIntelItemInput{
		IntelType: "phone", Title: "电话", Value: "13812345678", Source: "test",
	}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	s.listIntelItems(rec, httptest.NewRequest(http.MethodGet, "/api/intel-items?intel_type=email", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d: %s", rec.Code, rec.Body.String())
	}
	var page struct {
		Items  []map[string]any `json:"items"`
		Total  int              `json:"total"`
		Counts map[string]int   `json:"counts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Items) != 1 || page.Counts["email"] != 1 {
		t.Fatalf("page = %#v", page)
	}

	rec = httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPatch, "/api/intel-items/1", strings.NewReader(`{"status":"confirmed"}`))
	req.SetPathValue("id", strconv.FormatInt(id, 10))
	s.patchIntelItem(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status = %d: %s", rec.Code, rec.Body.String())
	}
	var status string
	if err := s.m.pg.QueryRow(`SELECT status FROM asset_intel_items WHERE id=?1`, id).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "confirmed" {
		t.Fatalf("status = %q", status)
	}
}

func TestIntelScanReadsSpilledBlobBody(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	tr := ensureTestTraffic(t, s)
	// 定位 traffic 数据目录：<dir>/_index/index.sqlite。
	var seq int
	var name, dbFile string
	rows, err := tr.DB().Query(`PRAGMA database_list`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		if err := rows.Scan(&seq, &name, &dbFile); err != nil {
			rows.Close()
			t.Fatal(err)
		}
	}
	rows.Close()
	if dbFile == "" {
		t.Skip("traffic db path unavailable")
	}
	dir := filepath.Dir(filepath.Dir(dbFile))

	body := strings.Repeat("A", 300*1024) + `;var tel="13812345678";`
	sum := sha256.Sum256([]byte(body))
	hash := hex.EncodeToString(sum[:])
	blobPath := filepath.Join(dir, "_blobs", "sha256", hash[:2], hash+".bin")
	if err := os.MkdirAll(filepath.Dir(blobPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(blobPath, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	preview := body[:8*1024]
	ts := time.Now().Unix()
	if _, err := tr.DB().Exec(`INSERT INTO exchanges(id,ts,host,method,url_template,url,status,content_type,req_len,resp_len,path)
VALUES('intel-blob',?,'acme.test','GET','/bundle.js','https://acme.test/bundle.js',200,'application/javascript',0,?,'')`, ts, len(body)); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.DB().Exec(`INSERT INTO exchange_bodies(id,req_head,req_body,resp_head,resp_body,resp_blob)
VALUES('intel-blob','','',?,?,?)`, "HTTP 200\nContent-Type: application/javascript\n", []byte(preview), hash); err != nil {
		t.Fatal(err)
	}
	if err := s.intelScanOnce(); err != nil {
		t.Fatal(err)
	}
	items, err := s.assetStore().ListAssetOpsRows("intel_items", db.AssetOpsFilter{Query: "13812345678", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 {
		t.Fatalf("blob body not scanned: %#v", items)
	}
}

func TestIntelScanDecodesGzipTraffic(t *testing.T) {
	s, _ := reconSyncTestServer(t)
	tr := ensureTestTraffic(t, s)
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write([]byte(`{"phone":"13812345678"}`)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	gz := buf.Bytes()
	ts := time.Now().Unix()
	if _, err := tr.DB().Exec(`INSERT INTO exchanges(id,ts,host,method,url_template,url,status,content_type,req_len,resp_len,path)
VALUES('intel-gzip',?,'acme.test','GET','/api','https://acme.test/api',200,'application/json',0,?,'')`, ts, len(gz)); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.DB().Exec(`INSERT INTO exchange_bodies(id,req_head,req_body,resp_head,resp_body)
VALUES('intel-gzip','','',?,?)`, "HTTP 200\nContent-Type: application/json\nContent-Encoding: gzip\n", gz); err != nil {
		t.Fatal(err)
	}
	if err := s.intelScanOnce(); err != nil {
		t.Fatal(err)
	}
	items, err := s.assetStore().ListAssetOpsRows("intel_items", db.AssetOpsFilter{Query: "13812345678", Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 {
		t.Fatalf("gzip body not scanned: %#v", items)
	}
}

func int64Value(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case float64:
		return int64(n)
	case int:
		return int64(n)
	}
	return 0
}
