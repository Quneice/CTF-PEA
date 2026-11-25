package llmrec

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// InflightState is where a tracked LLM call currently sits in its lifecycle:
//
//	connecting — the request was issued but no stream event arrived yet (server
//	             queueing / rate-limiting / cold start; a long connecting stretch is
//	             the "looks stuck" signature this view exists to expose);
//	streaming  — the first event arrived, the model is producing output.
type InflightState string

const (
	InflightConnecting InflightState = "connecting"
	InflightStreaming  InflightState = "streaming"
)

// InflightCall is one currently-running LLM call as exposed to the UI. Elapsed
// time is derived client-side from StartedAt (RFC3339), so the server never has
// to refresh derived data.
type InflightCall struct {
	ID        string        `json:"-"`
	SessionID string        `json:"session_id"` // transcript session ("conv-1", "exp1-worker-i3")
	Worker    string        `json:"worker"`     // agent lane ("auto", "worker", "planner", "judge", …)
	TaskID    string        `json:"task_id"`    // task registry id ("" for non-task callers)
	Profile   string        `json:"profile"`    // LLM profile name
	Model     string        `json:"model"`
	State     InflightState `json:"state"`
	StartedAt time.Time     `json:"started_at"`
}

// Inflight is the process-wide registry of currently-running LLM calls. One
// instance is shared by every Recorder (providers are cached per profile, but the
// package default is what Wrap wires), mirroring llmpool.Registry's
// process-sharing pattern. Entries live exactly as long as the call: Begin on
// stream start, End on finish — success, error, or consumer cancellation — so a
// vanished entry and a written llm_records row are the same event.
type Inflight struct {
	mu      sync.Mutex
	seq     int64
	entries map[string]InflightCall
}

// NewInflight returns an empty registry.
func NewInflight() *Inflight {
	return &Inflight{entries: make(map[string]InflightCall)}
}

// defaultInflight is the singleton wired by Wrap. The server process owns one
// Recorder set, so one package-level registry is the whole story.
var defaultInflight = NewInflight()

// DefaultInflight returns the process-wide registry Wrap registers against.
func DefaultInflight() *Inflight { return defaultInflight }

// Begin registers a call that just started consuming its stream and returns its
// tracking id (pass it to Streaming / End).
func (f *Inflight) Begin(call InflightCall) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	call.ID = strconv.FormatInt(f.seq, 10)
	call.State = InflightConnecting
	f.entries[call.ID] = call
	return call.ID
}

// Streaming marks the call's first stream event as arrived.
func (f *Inflight) Streaming(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if e, ok := f.entries[id]; ok {
		e.State = InflightStreaming
		f.entries[id] = e
	}
}

// End removes the call. Unknown / already-removed ids are no-ops.
func (f *Inflight) End(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.entries, id)
}

// Snapshot returns the currently running calls, oldest first (then by numeric id
// as the same-timestamp tiebreak), ready for JSON encoding.
func (f *Inflight) Snapshot() []InflightCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]InflightCall, 0, len(f.entries))
	for _, e := range f.entries {
		out = append(out, e)
	}
	slices.SortFunc(out, func(a, b InflightCall) int {
		if c := a.StartedAt.Compare(b.StartedAt); c != 0 {
			return c
		}
		return cmp.Or(
			cmp.Compare(len(a.ID), len(b.ID)),
			strings.Compare(a.ID, b.ID),
		)
	})
	return out
}
