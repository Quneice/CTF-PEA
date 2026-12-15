package server

import (
	"bytes"
	"context"
	"encoding/json"
	"iter"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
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

const serverTestNuclei = `id: ND003_confluence
info:
  name: Confluence fixture
  author: ctf-pentest
  severity: high
http:
  - raw:
      - |
        GET / HTTP/1.1
        Host: {{Hostname}}
    matchers:
      - type: status
        status:
          - 200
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

// sequenceLLMProvider returns one scripted response per Complete call.
type sequenceLLMProvider struct {
	responses []string
	calls     int
}

func (p *sequenceLLMProvider) next() string {
	i := p.calls
	p.calls++
	if i >= len(p.responses) {
		i = len(p.responses) - 1
	}
	if i < 0 {
		return ""
	}
	return p.responses[i]
}

func (p *sequenceLLMProvider) Stream(context.Context, llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		yield(llm.StreamEvent{Type: llm.SETextDelta, Text: p.next()}, nil)
	}
}

func (p *sequenceLLMProvider) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return accumulateStreamForTest(ctx, p.Stream, req)
}

func setSequenceGlobalLLM(s *Server, responses ...string) *sequenceLLMProvider {
	prov := &sequenceLLMProvider{responses: responses}
	s.cfgMu.Lock()
	s.llmProv = prov
	s.llmOn = true
	s.cfgMu.Unlock()
	return prov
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

func dualGenerationJSON(eligible bool, pythonCode, nucleiCode string) string {
	payload := map[string]any{
		"eligible": eligible, "confidence": "high", "reason": "fixture",
		"missing":   []string{},
		"request":   map[string]any{"method": "GET", "path": "/", "injection": "id"},
		"detection": map[string]any{"kind": "time", "detail": "delay>=5"},
	}
	if eligible {
		payload["python"] = map[string]any{"name": "Confluence fixture", "code": pythonCode}
		payload["nuclei"] = map[string]any{"name": "Confluence nuclei", "id": "ND003_confluence", "severity": "high", "code": nucleiCode}
	} else {
		payload["missing"] = []string{"缺少可检测特征"}
	}
	b, _ := json.Marshal(payload)
	return string(b)
}

func TestNdayGenerationRejectsDocWithExistingPoc(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	if _, err := st.CreatePoc(docID, "existing", serverTestPoc, "ai", "", "", ndaylib.PocLanguagePython, ndaylib.StaticValidate(serverTestPoc)); err != nil {
		t.Fatal(err)
	}
	setFakeGlobalLLM(s, dualGenerationJSON(true, serverTestPoc, serverTestNuclei))
	tok, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/nday/docs/"+strconv.FormatInt(docID, 10)+"/generate-poc", nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, r)
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate generation = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "已生成") {
		t.Fatalf("error body = %s", rec.Body.String())
	}
	pocs, err := st.ListPocs(ndaylib.PocFilter{DocID: docID, Page: 1, PageSize: 20})
	if err != nil || len(pocs) != 1 {
		t.Fatalf("duplicate generation created pocs: %+v, %v", pocs, err)
	}
}

func TestNdayGenerationEligibleCreatesTwoPocs(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, dualGenerationJSON(true, serverTestPoc, serverTestNuclei))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if gen.Status != ndaylib.GenEligible || gen.PocID == nil || gen.NucleiPocID == nil {
		t.Fatalf("generation = %+v", gen)
	}
	pythonPoc, err := st.GetPoc(*gen.PocID)
	if err != nil {
		t.Fatal(err)
	}
	nucleiPoc, err := st.GetPoc(*gen.NucleiPocID)
	if err != nil {
		t.Fatal(err)
	}
	if pythonPoc.Language != ndaylib.PocLanguagePython || pythonPoc.Status != ndaylib.PocReady {
		t.Fatalf("python poc = %+v", pythonPoc)
	}
	if nucleiPoc.Language != ndaylib.PocLanguageNuclei || nucleiPoc.Status != ndaylib.PocReady {
		t.Fatalf("nuclei poc = %+v", nucleiPoc)
	}
	if got := pythonPoc.CodePath; got[:len(ndaylib.PocLanguagePython)+1] != ndaylib.PocLanguagePython+"/" {
		t.Fatalf("python path = %q", got)
	}
	if got := nucleiPoc.CodePath; got[:len(ndaylib.PocLanguageNuclei)+1] != ndaylib.PocLanguageNuclei+"/" {
		t.Fatalf("nuclei path = %q", got)
	}
	if pythonPoc.CategoryCode != "S12" || nucleiPoc.CategoryCode != "S12" {
		t.Fatalf("classification = %q / %q", pythonPoc.CategoryCode, nucleiPoc.CategoryCode)
	}
	runs, err := st.CountPocRuns()
	if err != nil || runs != 0 {
		t.Fatalf("generation executed a POC: runs=%d err=%v", runs, err)
	}
}

func TestNdayGenerationRepairsInvalidDraft(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	badPython := serverTestPoc + "\nimport subprocess\n"
	badNuclei := "id: broken\n"
	prov := setSequenceGlobalLLM(s,
		dualGenerationJSON(true, badPython, badNuclei),
		dualGenerationJSON(true, serverTestPoc, serverTestNuclei),
	)
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if prov.calls != 2 {
		t.Fatalf("provider calls = %d, want 2", prov.calls)
	}
	if gen.Status != ndaylib.GenEligible || gen.PocID == nil || gen.NucleiPocID == nil {
		t.Fatalf("generation = %+v", gen)
	}
	for _, id := range []int64{*gen.PocID, *gen.NucleiPocID} {
		poc, err := st.GetPoc(id)
		if err != nil || poc.Status != ndaylib.PocReady {
			t.Fatalf("poc %d = %+v, %v", id, poc, err)
		}
	}
}

func TestNdayGenerationRepairIneligibleCreatesNoPoc(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	bad := dualGenerationJSON(true, serverTestPoc+"\nimport subprocess\n", "id: broken\n")
	prov := setSequenceGlobalLLM(s, bad, dualGenerationJSON(false, "", ""))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if prov.calls != 2 {
		t.Fatalf("provider calls = %d, want 2", prov.calls)
	}
	if gen.Status != ndaylib.GenIneligible || gen.PocID != nil || gen.NucleiPocID != nil {
		t.Fatalf("generation = %+v", gen)
	}
	if pocs, err := st.ListPocs(ndaylib.PocFilter{DocID: docID, Page: 1, PageSize: 20}); err != nil || len(pocs) != 0 {
		t.Fatalf("repaired-ineligible created POCs: %+v %v", pocs, err)
	}
}

func TestNdayGenerationStillInvalidAfterRepair(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	bad := dualGenerationJSON(true, serverTestPoc+"\nimport subprocess\n", "id: broken\n")
	prov := setSequenceGlobalLLM(s, bad, bad)
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if prov.calls != 2 {
		t.Fatalf("provider calls = %d, want 2", prov.calls)
	}
	if gen.Status != ndaylib.GenInvalid || gen.PocID == nil || gen.NucleiPocID == nil {
		t.Fatalf("generation = %+v", gen)
	}
	for _, id := range []int64{*gen.PocID, *gen.NucleiPocID} {
		poc, err := st.GetPoc(id)
		if err != nil || poc.Status != ndaylib.PocInvalid {
			t.Fatalf("poc %d = %+v, %v", id, poc, err)
		}
	}
}

func TestNdayGenerationIneligibleCreatesNoPoc(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, dualGenerationJSON(false, "", ""))
	genID, err := s.startNdayGeneration(docID)
	if err != nil {
		t.Fatal(err)
	}
	gen := waitGeneration(t, st, genID)
	if gen.Status != ndaylib.GenIneligible || gen.PocID != nil || gen.NucleiPocID != nil {
		t.Fatalf("generation = %+v", gen)
	}
	if pocs, err := st.ListPocs(ndaylib.PocFilter{DocID: docID, Page: 1, PageSize: 20}); err != nil || len(pocs) != 0 {
		t.Fatalf("ineligible generation created POCs: %+v %v", pocs, err)
	}
}

func TestNdayGenerationInvalidCodeIsStoredInvalid(t *testing.T) {
	s, st, docID := ndayGenFixture(t)
	setFakeGlobalLLM(s, dualGenerationJSON(true, serverTestPoc+"\nimport subprocess\n", serverTestNuclei))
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
	setFakeGlobalLLM(s, dualGenerationJSON(true, serverTestPoc, serverTestNuclei))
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
	if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(`"eligible"`)) ||
		!bytes.Contains(rec.Body.Bytes(), []byte(`"nuclei_poc_id"`)) {
		t.Fatalf("get generation = %d %s", rec.Code, rec.Body.String())
	}
}
