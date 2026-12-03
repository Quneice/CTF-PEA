package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/assetimport"
)

func searchEngineTestServer(t *testing.T) (*Server, *db.DB) {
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
	t.Cleanup(func() {
		_, _ = pg.Exec(`DELETE FROM settings WHERE key LIKE 'search_engine.%'`)
	})
	return s, pg
}

// TestSearchEnginesCredMasked: PUT stores full keys locally; GET never returns
// them — only configured flags and 4-char tails.
func TestSearchEnginesCredMasked(t *testing.T) {
	s, _ := searchEngineTestServer(t)

	body := `{"fofa":{"email":"ops@example.com","key":"fofa-key-abcd1234"},"quake":{"token":"quake-tok-zz"}}`
	w := httptest.NewRecorder()
	s.putSearchEngines(w, httptest.NewRequest("PUT", "/api/settings/search-engines", strings.NewReader(body)))
	if w.Code != 200 {
		t.Fatalf("put status: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	s.getSearchEngines(w, httptest.NewRequest("GET", "/api/settings/search-engines", nil))
	resp := w.Body.String()
	if strings.Contains(resp, "fofa-key-abcd1234") || strings.Contains(resp, "quake-tok-zz") {
		t.Fatalf("full key leaked in GET: %s", resp)
	}
	var out map[string]map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	fofa := out["fofa"]
	if fofa["email"] != "ops@example.com" {
		t.Fatalf("email missing: %v", fofa)
	}
	if fofa["configured"] != true {
		t.Fatalf("configured flag missing: %v", fofa)
	}
	if masked, _ := fofa["key_masked"].(string); !strings.HasSuffix(masked, "1234") || strings.Contains(masked, "fofa-key") {
		t.Fatalf("mask wrong: %q", masked)
	}
	if out["hunter"]["configured"] == true {
		t.Fatalf("hunter should be unconfigured: %v", out["hunter"])
	}
}

// TestSearchEnginesPutPartial: omitted/null fields preserve; explicit "" clears.
func TestSearchEnginesPutPartial(t *testing.T) {
	s, pg := searchEngineTestServer(t)

	s.putSearchEngines(httptest.NewRecorder(), httptest.NewRequest("PUT", "/x",
		strings.NewReader(`{"fofa":{"email":"a@b.c","key":"keep-me"},"hunter":{"api_key":"hunter-keep"}}`)))

	s.putSearchEngines(httptest.NewRecorder(), httptest.NewRequest("PUT", "/x",
		strings.NewReader(`{"fofa":{"key":null},"shodan":{"api_key":""}}`)))

	if v, ok, _ := pg.GetSetting("search_engine.fofa.key"); !ok || v != "keep-me" {
		t.Fatalf("null must preserve: %q %v", v, ok)
	}
	if v, ok, _ := pg.GetSetting("search_engine.hunter.api_key"); !ok || v != "hunter-keep" {
		t.Fatalf("untouched engine must preserve: %q %v", v, ok)
	}
	if v, ok, _ := pg.GetSetting("search_engine.shodan.api_key"); ok && v != "" {
		t.Fatalf("empty string must clear: %q %v", v, ok)
	}
}

// TestSearchEngineTest: the connectivity probe reaches an injected base URL,
// reports ok/total on success and the platform error (without the key) on failure.
func TestSearchEngineTest(t *testing.T) {
	s, _ := searchEngineTestServer(t)
	s.putSearchEngines(httptest.NewRecorder(), httptest.NewRequest("PUT", "/x",
		strings.NewReader(`{"fofa":{"email":"ops@example.com","key":"probe-key-qq77"}}`)))

	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("key") != "probe-key-qq77" {
			t.Errorf("key not sent: %q", r.URL.RawQuery)
		}
		w.Write([]byte(`{"error":false,"errmsg":"","size":42,"results":[["h","1.2.3.4","443","https","d","https://h/","t","","","","","","","","","","",""]]}`)) //nolint:errcheck
	}))
	defer mock.Close()

	s.searchEngineBases = map[string]string{"fofa": mock.URL}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/settings/search-engines/{engine}/test", s.testSearchEngine)
	req := httptest.NewRequest("POST", "/api/settings/search-engines/fofa/test", strings.NewReader(`{}`))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("test status: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		OK    bool  `json:"ok"`
		Total int64 `json:"total"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !out.OK || out.Total != 42 {
		t.Fatalf("probe result: %+v (%s)", out, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "probe-key-qq77") {
		t.Fatalf("key leaked: %s", w.Body.String())
	}

	// failing probe surfaces platform message
	mockErr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"error":true,"errmsg":"账号无效"}`)) //nolint:errcheck
	}))
	defer mockErr.Close()
	s.searchEngineBases = map[string]string{"fofa": mockErr.URL}
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/settings/search-engines/fofa/test", strings.NewReader(`{}`)))
	var out2 struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out2)
	if out2.OK || !strings.Contains(out2.Error, "账号无效") || strings.Contains(out2.Error, "probe-key-qq77") {
		t.Fatalf("failure probe: %+v", out2)
	}
}

// TestSearchEngineTestUnconfigured: probe without credentials → ok=false with hint.
func TestSearchEngineTestUnconfigured(t *testing.T) {
	s, _ := searchEngineTestServer(t)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/settings/search-engines/{engine}/test", s.testSearchEngine)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/settings/search-engines/quake/test", strings.NewReader(`{}`)))
	var out struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out.OK || out.Error == "" {
		t.Fatalf("unconfigured probe: %+v (%s)", out, w.Body.String())
	}
	_ = assetimport.Names
}
