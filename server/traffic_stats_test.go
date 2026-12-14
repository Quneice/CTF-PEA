package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/Quneice/CTF-PEA/traffic"
)

// seedExchange inserts a minimal exchange row; stats only reads the index
// columns, so no captured bodies are needed.
func seedExchange(t *testing.T, tr *traffic.Traffic, id string, ts int64, host, method, tmpl, url string, reqLen, respLen int) {
	t.Helper()
	_, err := tr.DB().Exec(`INSERT INTO exchanges(id,ts,host,method,url_template,url,status,content_type,req_len,resp_len,path)
VALUES(?,?,?,?,?,?,?,?,?,?,'')`, id, ts, host, method, tmpl, url, 200, "text/html", reqLen, respLen)
	if err != nil {
		t.Fatalf("seed exchange %s: %v", id, err)
	}
}

func TestGetTrafficStatsWithoutTraffic(t *testing.T) {
	s := &Server{m: &Manager{}}
	rec := httptest.NewRecorder()
	s.getTrafficStats(rec, httptest.NewRequest(http.MethodGet, "/api/traffic/stats", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	var body struct {
		Enabled   bool             `json:"enabled"`
		Count     int64            `json:"count"`
		Protocols []map[string]any `json:"protocols"`
		Methods   []map[string]any `json:"methods"`
		Addresses []map[string]any `json:"addresses"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Enabled || body.Count != 0 {
		t.Fatalf("body = %+v, want disabled/zero", body)
	}
	if body.Protocols == nil || body.Methods == nil || body.Addresses == nil {
		t.Fatalf("slices must decode as [] not null: %+v", body)
	}
}

func TestGetTrafficStatsAggregatesAndFilters(t *testing.T) {
	tr, err := traffic.Open(filepath.Join(t.TempDir(), "traffic"), "127.0.0.1:0")
	if err != nil {
		t.Fatalf("open traffic: %v", err)
	}
	t.Cleanup(func() { _ = tr.Close() })

	seedExchange(t, tr, "e1", 1000, "10.0.0.1", "GET", "/a/{id}", "https://10.0.0.1/a/1", 10, 20)
	seedExchange(t, tr, "e2", 1005, "10.0.0.1", "GET", "/b", "https://10.0.0.1/b", 1, 2)
	seedExchange(t, tr, "e3", 1010, "example.com", "POST", "/c", "http://example.com/c", 3, 4)

	s := &Server{m: &Manager{traffic: tr}}

	// Unfiltered: three exchanges across two hosts.
	rec := httptest.NewRecorder()
	s.getTrafficStats(rec, httptest.NewRequest(http.MethodGet, "/api/traffic/stats", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var all trafficStatsResp
	if err := json.Unmarshal(rec.Body.Bytes(), &all); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if all.Count != 3 || all.Hosts != 2 || all.Endpoints != 3 {
		t.Fatalf("count/hosts/endpoints = %d/%d/%d, want 3/2/3", all.Count, all.Hosts, all.Endpoints)
	}
	if all.DurationSeconds != 10 || all.TotalBytes != 40 {
		t.Fatalf("duration/bytes = %d/%d, want 10/40", all.DurationSeconds, all.TotalBytes)
	}
	if len(all.Addresses) != 2 || all.Addresses[0].Host != "10.0.0.1" {
		t.Fatalf("addresses = %+v, want 10.0.0.1 first", all.Addresses)
	}

	// Filtered: host=10.0.0.1 only, and the response-size bounds are unset.
	rec = httptest.NewRecorder()
	s.getTrafficStats(rec, httptest.NewRequest(http.MethodGet, "/api/traffic/stats?host=10.0.0.1&resp_min=-1&resp_max=-1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body.String())
	}
	var filtered trafficStatsResp
	if err := json.Unmarshal(rec.Body.Bytes(), &filtered); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if filtered.Count != 2 || filtered.Hosts != 1 || filtered.Endpoints != 2 {
		t.Fatalf("filtered = %+v, want count 2 / hosts 1 / endpoints 2", filtered.Stats)
	}
	if filtered.TotalBytes != 33 {
		t.Fatalf("filtered bytes = %d, want 33", filtered.TotalBytes)
	}
	if len(filtered.Protocols) != 1 || filtered.Protocols[0].Name != "https" {
		t.Fatalf("filtered protocols = %+v, want only https", filtered.Protocols)
	}
	if len(filtered.Addresses) != 1 || filtered.Addresses[0] != (traffic.AddressStat{Host: "10.0.0.1", Requests: 2, Bytes: 33, Endpoints: 2, LastTS: 1005}) {
		t.Fatalf("filtered addresses = %+v", filtered.Addresses)
	}
}
