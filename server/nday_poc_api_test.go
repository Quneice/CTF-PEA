package server

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

func TestNdayPocLibraryAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	v := ndaylib.StaticValidate(serverTestPoc)
	poc, err := st.CreatePoc(docID, "fixture poc", serverTestPoc, "manual", "CVE-2022-26134", "Confluence", v)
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
