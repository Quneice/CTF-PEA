package server

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

func TestNdayPocLibraryFilters(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	if _, err := st.CreatePoc(docID, "python", serverTestPoc, "ai", "", "", ndaylib.PocLanguagePython, ndaylib.StaticValidate(serverTestPoc)); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreatePoc(docID, "nuclei", serverTestNuclei, "ai", "", "", ndaylib.PocLanguageNuclei, ndaylib.ValidateNucleiYAML(serverTestNuclei)); err != nil {
		t.Fatal(err)
	}
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	get := func(path string) []ndaylib.Poc {
		t.Helper()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		if rec.Code != 200 {
			t.Fatalf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
		var body struct {
			Items []ndaylib.Poc `json:"items"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Items
	}
	byLanguage := get("/api/nday/pocs?language=nuclei")
	if len(byLanguage) != 1 || byLanguage[0].Language != ndaylib.PocLanguageNuclei {
		t.Fatalf("language filter = %+v", byLanguage)
	}
	if got := get("/api/nday/pocs?category=知识共享"); len(got) != 2 {
		t.Fatalf("category filter = %+v", got)
	}
	if got := get("/api/nday/pocs?vendor=Confl"); len(got) != 2 {
		t.Fatalf("vendor filter = %+v", got)
	}
}

func TestNdayDeletePocAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	poc, err := st.CreatePoc(docID, "to delete", serverTestPoc, "ai", "", "", ndaylib.PocLanguagePython, ndaylib.StaticValidate(serverTestPoc))
	if err != nil {
		t.Fatal(err)
	}
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}
	path := "/api/nday/pocs/" + strconv.FormatInt(poc.ID, 10)
	if rec := do("DELETE", path); rec.Code != 204 {
		t.Fatalf("DELETE %s = %d %s", path, rec.Code, rec.Body.String())
	}
	if _, err := st.GetPoc(poc.ID); err == nil {
		t.Fatal("deleted poc still readable")
	}
	if _, err := os.Stat(filepath.Join(st.PocsDir(), poc.CodePath)); !os.IsNotExist(err) {
		t.Fatalf("poc file still exists: %v", err)
	}
	if rec := do("DELETE", path); rec.Code != 404 {
		t.Fatalf("second DELETE = %d %s", rec.Code, rec.Body.String())
	}
}

func TestNdayNucleiPocValidationAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	v := ndaylib.ValidateNucleiYAML(serverTestNuclei)
	if !v.OK {
		t.Fatalf("fixture yaml invalid: %+v", v)
	}
	poc, err := st.CreatePoc(docID, "nuclei fixture", serverTestNuclei, "ai", "", "", ndaylib.PocLanguageNuclei, v)
	if err != nil {
		t.Fatal(err)
	}
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}
	rec := do("POST", "/api/nday/pocs/"+strconv.FormatInt(poc.ID, 10)+"/validate", "")
	if rec.Code != 200 {
		t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
	}
	var validation ndaylib.ValidationResult
	if err := json.Unmarshal(rec.Body.Bytes(), &validation); err != nil || !validation.OK {
		t.Fatalf("validation = %+v (%v)", validation, err)
	}
	body, _ := json.Marshal(map[string]any{"name": "nuclei fixture", "code": serverTestNuclei, "status": "ready"})
	rec = do("PUT", "/api/nday/pocs/"+strconv.FormatInt(poc.ID, 10), string(body))
	if rec.Code != 200 {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	var updated ndaylib.Poc
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil || updated.Status != ndaylib.PocReady {
		t.Fatalf("updated = %+v (%v)", updated, err)
	}
}

func TestNdayPocExportAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	if _, err := st.CreatePoc(docID, "fixture", serverTestPoc, "manual", "", "", ndaylib.PocLanguagePython, ndaylib.StaticValidate(serverTestPoc)); err != nil {
		t.Fatal(err)
	}
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", "/api/nday/pocs/export", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}
	dest := t.TempDir()
	rec := do(map[string]any{"dest": dest})
	if rec.Code != 200 {
		t.Fatalf("export = %d %s", rec.Code, rec.Body.String())
	}
	var result ndaylib.ExportResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || result.Exported != 1 {
		t.Fatalf("result = %+v (%v)", result, err)
	}
	found := false
	if err := filepath.Walk(dest, func(path string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() && strings.HasSuffix(path, ".py") {
			found = true
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if !found {
		t.Fatal("exported POC file not found")
	}
	if rec := do(map[string]any{"dest": ""}); rec.Code != 400 {
		t.Fatalf("empty dest accepted: %d %s", rec.Code, rec.Body.String())
	}
}

func TestNdayPocLibraryAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	v := ndaylib.StaticValidate(serverTestPoc)
	poc, err := st.CreatePoc(docID, "fixture poc", serverTestPoc, "manual", "CVE-2022-26134", "Confluence", ndaylib.PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}

	rec := do("GET", "/api/nday/pocs?doc_id="+strconv.FormatInt(docID, 10), "")
	if rec.Code != 200 {
		t.Fatalf("list pocs = %d %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []struct {
			ID int64 `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Items) != 1 || list.Items[0].ID != poc.ID {
		t.Fatalf("list = %+v (%v)", list, err)
	}

	rec = do("GET", "/api/nday/pocs/"+strconv.FormatInt(poc.ID, 10), "")
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte("--target")) {
		t.Fatalf("get poc = %d %s", rec.Code, rec.Body.String())
	}

	badCode := serverTestPoc + "\nimport subprocess\n"
	body, _ := json.Marshal(map[string]any{"name": "renamed", "code": badCode, "status": "ready"})
	rec = do("PUT", "/api/nday/pocs/"+strconv.FormatInt(poc.ID, 10), string(body))
	if rec.Code != 200 {
		t.Fatalf("update poc = %d %s", rec.Code, rec.Body.String())
	}
	var updated ndaylib.Poc
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Name != "renamed" || updated.Status != ndaylib.PocInvalid {
		t.Fatalf("updated = %+v", updated)
	}
	if !bytes.Contains([]byte(updated.Validation), []byte("subprocess")) {
		t.Fatalf("validation missing reason: %s", updated.Validation)
	}

	rec = do("POST", "/api/nday/pocs/"+strconv.FormatInt(poc.ID, 10)+"/validate", "")
	if rec.Code != 200 {
		t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
	}
	var validation ndaylib.ValidationResult
	if err := json.Unmarshal(rec.Body.Bytes(), &validation); err != nil || validation.OK {
		t.Fatalf("validation = %+v (%v)", validation, err)
	}
}
