package llmrec

import (
	"context"
	"iter"
	"testing"

	"github.com/Autumn-27/norma/llm"
	"github.com/Autumn-27/norma/transcript"
)

// inspectingProvider runs check() inside its stream closure — i.e. after the
// Recorder has registered the call but before the first event — so the test can
// observe the "connecting" phase that a consumer-side snapshot can never see.
type inspectingProvider struct {
	completeProvider
	check func()
}

func (p inspectingProvider) Stream(context.Context, llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		p.check()
		if !yield(llm.StreamEvent{Type: llm.SETextDelta, Text: "hi"}, nil) {
			return
		}
		yield(llm.StreamEvent{Type: llm.SEMessageStop}, nil)
	}
}

// TestStreamInflightLifecycle pins the wiring: register when the consumer starts
// draining, connecting → streaming on the first event, deregister when the stream
// ends normally.
func TestStreamInflightLifecycle(t *testing.T) {
	var sawConnecting, sawStreaming bool
	var entrySession, entryModel string
	inner := inspectingProvider{check: func() {
		snap := DefaultInflight().Snapshot()
		if len(snap) == 1 && snap[0].State == InflightConnecting {
			sawConnecting = true
			entrySession, entryModel = snap[0].SessionID, snap[0].Model
		}
	}}
	rec := Wrap(inner, nil, "deepseek-v4-pro", "lin", "", "", func() bool { return false })
	ctx := transcript.WithSessionID(t.Context(), "conv-1")
	for range rec.Stream(ctx, llm.CompletionRequest{}) {
		if snap := DefaultInflight().Snapshot(); len(snap) == 1 && snap[0].State == InflightStreaming {
			sawStreaming = true
		}
	}
	if !sawConnecting {
		t.Fatal("call never observed in connecting state during stream")
	}
	if entrySession != "conv-1" || entryModel != "deepseek-v4-pro" {
		t.Fatalf("entry session=%q model=%q want conv-1/deepseek-v4-pro", entrySession, entryModel)
	}
	if !sawStreaming {
		t.Fatal("call never observed in streaming state after first event")
	}
	if snap := DefaultInflight().Snapshot(); len(snap) != 0 {
		t.Fatalf("entry leaked after normal completion: %+v", snap)
	}
}

// errorProvider yields one event, then fails — the entry must be gone by the time
// the consumer sees the error.
type errorProvider struct{ completeProvider }

func (errorProvider) Stream(context.Context, llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		if !yield(llm.StreamEvent{Type: llm.SETextDelta, Text: "partial"}, nil) {
			return
		}
		yield(llm.StreamEvent{}, context.DeadlineExceeded)
	}
}

func TestStreamInflightClearedOnError(t *testing.T) {
	rec := Wrap(errorProvider{}, nil, "m", "p", "", "", func() bool { return false })
	ctx := transcript.WithSessionID(t.Context(), "exp7-worker-i1")
	sawErr := false
	for _, err := range rec.Stream(ctx, llm.CompletionRequest{}) {
		if err != nil {
			sawErr = true
			if snap := DefaultInflight().Snapshot(); len(snap) != 0 {
				t.Fatalf("entry still present at error event: %+v", snap)
			}
		}
	}
	if !sawErr {
		t.Fatal("provider error never reached the consumer")
	}
}

// TestStreamInflightClearedOnConsumerBreak covers the abandoned-stream path: the
// consumer stops draining mid-stream (break), which must still deregister via the
// deferred finish.
func TestStreamInflightClearedOnConsumerBreak(t *testing.T) {
	inner := inspectingProvider{check: func() {}}
	rec := Wrap(inner, nil, "m", "p", "", "", func() bool { return false })
	ctx := transcript.WithSessionID(t.Context(), "conv-9")
	for range rec.Stream(ctx, llm.CompletionRequest{}) {
		break // abandon after the first event
	}
	if snap := DefaultInflight().Snapshot(); len(snap) != 0 {
		t.Fatalf("entry leaked after consumer break: %+v", snap)
	}
}
