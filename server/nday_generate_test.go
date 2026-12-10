package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/Autumn-27/norma/llm"
	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

const serverTestPoc = `#!/usr/bin/env python3
import argparse
import json

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--proxy", default="")
    ap.add_argument("--timeout", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    print(json.dumps({"vulnerable": False, "evidence": "not triggered"}))

if __name__ == "__main__":
    main()
`

func ndayGenFixture(t *testing.T) (*Server, *ndaylib.Store, int64) {
	t.Helper()
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	t.Cleanup(func() { m.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		cancel()
		s.Close()
	})
	root := t.TempDir()
	writeNdayFixture(t, root)
	st := s.ensureNday()
	if st == nil {
		t.Fatal("nday store unavailable")
	}
	if err := st.Sync(context.Background(), root, nil); err != nil {
		t.Fatal(err)
	}
	res, err := st.Search(ndaylib.SearchQuery{Q: "Confluence", Page: 1, PageSize: 10})
	if err != nil || len(res.Items) != 1 {
		t.Fatalf("fixture search = %+v, %v", res, err)
	}
	return s, st, res.Items[0].ID
}

func setFakeGlobalLLM(s *Server, text string) {
	fake := &scriptedLLMProvider{events: []llm.StreamEvent{{Type: llm.SETextDelta, Text: text}}}
	s.cfgMu.Lock()
	s.llmProv = fake
	s.llmOn = true
	s.cfgMu.Unlock()
}

func waitGeneration(t *testing.T, st *ndaylib.Store, id int64) *ndaylib.Generation {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		gen, err := st.GetGeneration(id)
		if err != nil {
			t.Fatal(err)
		}
		switch gen.Status {
		case ndaylib.GenEligible, ndaylib.GenIneligible, ndaylib.GenInvalid, ndaylib.GenFailed:
			return gen
		}
		if time.Now().After(deadline) {
			t.Fatalf("generation did not finish: %+v", gen)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func generationJSON(eligible bool, code string) string {
	payload := map[string]any{
		"eligible": eligible, "confidence": "high", "reason": "fixture",
		"missing": []string{},
	}
	if eligible {
		payload["poc"] = map[string]any{"name": "Confluence fixture", "code": code}
	} else {
		payload["missing"] = []string{"缺少可检测特征"}
	}
	b, _ := json.Marshal(payload)
	return string(b)
}

func TestNdayGenerationEligibleCreatesReadyPoc(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, generationJSON(true, serverTestPoc))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if gen.Status != ndaylib.GenEligible || gen.PocID == nil {
		t.Fatalf("generation = %+v", gen)
	}
	poc, err := st.GetPoc(*gen.PocID)
	if err != nil {
		t.Fatal(err)
	}
	if poc.Status != ndaylib.PocReady || poc.Code != serverTestPoc || poc.DocID != docID {
		t.Fatalf("poc = %+v", poc)
	}
	runs, err := st.CountPocRuns()
	if err != nil || runs != 0 {
		t.Fatalf("generation executed a POC: runs=%d err=%v", runs, err)
	}
}

func TestNdayGenerationIneligibleCreatesNoPoc(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, generationJSON(false, ""))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if gen.Status != ndaylib.GenIneligible || gen.PocID != nil {
		t.Fatalf("generation = %+v", gen)
	}
	if pocs, err := st.ListPocs(ndaylib.PocFilter{DocID: docID, Page: 1, PageSize: 20}); err != nil || len(pocs) != 0 {
		t.Fatalf("ineligible generation created POCs: %+v %v", pocs, err)
	}
}

func TestNdayGenerationInvalidCodeIsStoredInvalid(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, generationJSON(true, serverTestPoc+"\nimport subprocess\n"))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if gen.Status != ndaylib.GenInvalid || gen.PocID == nil {
		t.Fatalf("generation = %+v", gen)
	}
	poc, err := st.GetPoc(*gen.PocID)
	if err != nil || poc.Status != ndaylib.PocInvalid {
		t.Fatalf("poc = %+v, %v", poc, err)
	}
}

func TestNdayGenerationRequiresProvider(t *testing.T) {
	s, _, docID := ndayGenFixture(t)
	// The server test DB is shared; a previous test may have installed a global
	// provider. Clear it explicitly for this isolation check.
	s.cfgMu.Lock()
	s.llmProv = nil
	s.llmOn = false
	s.cfgMu.Unlock()
	if _, err := s.startNdayGeneration(docID); err == nil {
		t.Fatal("generation started without a global LLM")
	}
}

func TestNdayGenerateAPI(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, generationJSON(true, serverTestPoc))
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, r)
		return rec
	}
	rec := do("POST", "/api/nday/docs/"+strconv.FormatInt(docID, 10)+"/generate-poc")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate api = %d %s", rec.Code, rec.Body.String())
	}
	var accepted struct {
		GenerationID int64 `json:"generation_id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &accepted); err != nil || accepted.GenerationID <= 0 {
		t.Fatalf("accepted = %+v (%v)", accepted, err)
	}
	gen := waitGeneration(t, st, accepted.GenerationID)
	if gen.Status != ndaylib.GenEligible {
		t.Fatalf("generation = %+v", gen)
	}
	rec = do("GET", "/api/nday/generations/"+strconv.FormatInt(accepted.GenerationID, 10))
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"eligible"`)) {
		t.Fatalf("get generation = %d %s", rec.Code, rec.Body.String())
	}
}
