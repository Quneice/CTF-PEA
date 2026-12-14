package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func writeNdayFixture(t *testing.T, root string) {
	t.Helper()
	files := map[string]string{
		"Z200 内容管理系统 CMS/S1 WordPress/ND001 CVE-2017-5487 用户信息泄漏.md": "# ND001\n\npayload:\n\n```\n/wp-json/wp/v2/users/\n```\n\n![shot](assets/shot.png)\n",
		"Z200 内容管理系统 CMS/S1 WordPress/assets/shot.png":               "png-bytes",
		"Z200 内容管理系统 CMS/S1 WordPress/notes.txt":                     "not an image",
		"My_template/S12_知识共享WIKI/S2_Confluence/CVE-2022-26134.yaml": "id: CVE-2022-26134\n\ninfo:\n  name: Confluence - Remote Code Execution\n",
	}
	for rel, body := range files {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestNdayStatusOffersDefaultRootOnlyBeforeFirstSave(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	defer m.Close()
	dataDir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, dataDir, dataDir, dataDir)
	defer s.Close()
	defer cancel()

	def := t.TempDir()
	t.Setenv("CTF_PENTEST_NDAY_ROOT", def)
	if got := s.ndayStatusSnapshot().DefaultRoot; got != def {
		t.Fatalf("default_root before save = %q, want %q", got, def)
	}
	if err := s.m.pg.SetSetting("nday.root", ""); err != nil {
		t.Fatal(err)
	}
	if got := s.ndayStatusSnapshot().DefaultRoot; got != "" {
		t.Fatalf("default_root after explicit empty save = %q, want empty", got)
	}
}

func TestNdaySettingsNucleiPath(t *testing.T) {
	s, _, _ := ndayGenFixture(t)
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path string, body any) *httptest.ResponseRecorder {
		var r *http.Request
		if body != nil {
			b, _ := json.Marshal(body)
			r = httptest.NewRequest(method, path, bytes.NewReader(b))
		} else {
			r = httptest.NewRequest(method, path, nil)
		}
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}

	bin := filepath.Join(t.TempDir(), "nuclei.exe")
	if err := os.WriteFile(bin, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := do("PUT", "/api/nday/settings", map[string]any{"nuclei_path": bin})
	if rec.Code != 200 {
		t.Fatalf("save nuclei path: %d %s", rec.Code, rec.Body.String())
	}
	var status struct {
		NucleiPath  string `json:"nuclei_path"`
		NucleiFound bool   `json:"nuclei_found"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatal(err)
	}
	if status.NucleiPath != bin || !status.NucleiFound {
		t.Fatalf("status = %+v", status)
	}

	missing := filepath.Join(t.TempDir(), "missing.exe")
	if rec := do("PUT", "/api/nday/settings", map[string]any{"nuclei_path": missing}); rec.Code != 400 {
		t.Fatalf("missing nuclei path accepted: %d %s", rec.Code, rec.Body.String())
	}
}

func TestNdaySettingsIndexSearchDocAndAsset(t *testing.T) {
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	defer m.Close()
	dataDir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, dataDir, dataDir, dataDir)
	defer s.Close()
	defer cancel() // stop proxy-pool supervision before Close waits on it
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path string, body any) *httptest.ResponseRecorder {
		var r *http.Request
		if body != nil {
			b, _ := json.Marshal(body)
			r = httptest.NewRequest(method, path, bytes.NewReader(b))
		} else {
			r = httptest.NewRequest(method, path, nil)
		}
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}

	root := t.TempDir()
	writeNdayFixture(t, root)
	if rec := do("PUT", "/api/nday/settings", map[string]string{"root": root}); rec.Code != 200 {
		t.Fatalf("set settings: %d %s", rec.Code, rec.Body.String())
	}
	deadline := time.Now().Add(10 * time.Second)
	var status map[string]any
	for {
		rec := do("GET", "/api/nday/status", nil)
		if rec.Code != 200 {
			t.Fatalf("status: %d %s", rec.Code, rec.Body.String())
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &status)
		build, _ := status["build"].(map[string]any)
		running, _ := build["running"].(bool)
		docs, _ := status["docs"].(float64)
		if !running && docs >= 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("index did not finish: %v", status)
		}
		time.Sleep(50 * time.Millisecond)
	}

	rec := do("GET", "/api/nday/facets", nil)
	if rec.Code != 200 {
		t.Fatalf("facets: %d %s", rec.Code, rec.Body.String())
	}
	var facets struct {
		Total      int `json:"total"`
		Categories []struct {
			Name    string `json:"name"`
			Count   int    `json:"count"`
			Vendors []struct {
				Name  string `json:"name"`
				Count int    `json:"count"`
			} `json:"vendors"`
		} `json:"categories"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &facets); err != nil {
		t.Fatal(err)
	}
	if facets.Total != 2 || len(facets.Categories) != 2 || facets.Categories[0].Vendors[0].Count != 1 {
		t.Fatalf("facets = %+v", facets)
	}

	rec = do("GET", "/api/nday/search?q=Confluence&page=1&page_size=20", nil)
	if rec.Code != 200 {
		t.Fatalf("search: %d %s", rec.Code, rec.Body.String())
	}
	var search struct {
		Total int `json:"total"`
		Items []struct {
			ID    int64  `json:"id"`
			Title string `json:"title"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &search); err != nil {
		t.Fatal(err)
	}
	if search.Total != 1 || len(search.Items) != 1 || !strings.Contains(search.Items[0].Title, "Confluence") {
		t.Fatalf("search = %+v", search)
	}
	docID := search.Items[0].ID

	rec = do("GET", "/api/nday/docs/"+strconv.FormatInt(docID, 10), nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "Remote Code Execution") {
		t.Fatalf("doc: %d %s", rec.Code, rec.Body.String())
	}

	// Find the WordPress doc id for the image test.
	rec = do("GET", "/api/nday/search?q=CVE-2017-5487", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &search)
	if search.Total != 1 {
		t.Fatalf("wordpress search = %+v", search)
	}
	wpID := search.Items[0].ID
	rec = do("GET", "/api/nday/docs/"+strconv.FormatInt(wpID, 10)+"/asset?rel=assets/shot.png", nil)
	if rec.Code != 200 || rec.Body.String() != "png-bytes" {
		t.Fatalf("asset: %d %q", rec.Code, rec.Body.String())
	}
	rec = do("GET", "/api/nday/docs/"+strconv.FormatInt(wpID, 10)+"/asset?rel=../../../secret.txt", nil)
	if rec.Code == 200 || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("traversal was served: %d %q", rec.Code, rec.Body.String())
	}
	rec = do("GET", "/api/nday/docs/"+strconv.FormatInt(wpID, 10)+"/asset?rel=notes.txt", nil)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("non-image asset = %d, want 415", rec.Code)
	}

	if rec := do("PUT", "/api/nday/settings", map[string]string{"root": filepath.Join(t.TempDir(), "missing")}); rec.Code != 400 {
		t.Fatalf("missing root accepted: %d %s", rec.Code, rec.Body.String())
	}
}
