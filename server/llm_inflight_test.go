package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/llmrec"
)

// GET /api/llm/inflight surfaces the llmrec in-flight registry as JSON for the
// UI's live view. The handler touches no store — only the registry — so a bare
// Server suffices.
func TestLLMInflightEndpointListsRunningCalls(t *testing.T) {
	f := llmrec.DefaultInflight()
	id := f.Begin(llmrec.InflightCall{
		SessionID: "conv-1", Worker: "auto", Profile: "lin",
		Model: "deepseek-v4-pro", StartedAt: time.Now(),
	})
	defer f.End(id)

	s := &Server{}
	rec := httptest.NewRecorder()
	s.pgLLMInflight(rec, httptest.NewRequest(http.MethodGet, "/api/llm/inflight", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Calls []llmrec.InflightCall `json:"calls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	if len(body.Calls) != 1 {
		t.Fatalf("calls=%+v want exactly the one seeded call", body.Calls)
	}
	c := body.Calls[0]
	if c.SessionID != "conv-1" || c.Worker != "auto" || c.Profile != "lin" || c.Model != "deepseek-v4-pro" {
		t.Fatalf("call payload mismatch: %+v", c)
	}
	if c.State != llmrec.InflightConnecting {
		t.Fatalf("state=%q want connecting", c.State)
	}
}

// The idle shape matters: "calls" must be [] (JSON array), never null, so the UI
// can map over it unguarded.
func TestLLMInflightEndpointEmptyIsArray(t *testing.T) {
	s := &Server{}
	rec := httptest.NewRecorder()
	s.pgLLMInflight(rec, httptest.NewRequest(http.MethodGet, "/api/llm/inflight", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (%s)", err, rec.Body.String())
	}
	calls, ok := body["calls"].([]any)
	if !ok {
		t.Fatalf("calls=%v (%T) want empty JSON array", body["calls"], body["calls"])
	}
	if len(calls) != 0 {
		t.Fatalf("calls=%v want empty", calls)
	}
}
