package server

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

func phaseTestIntent(phase string) *db.Node {
	payload, _ := json.Marshal(map[string]any{"summary": "test", "phase": phase})
	return &db.Node{ID: 1, Kind: db.KindIntent, Payload: payload}
}

func TestPhaseOfIntent(t *testing.T) {
	if got := phaseOfIntent(phaseTestIntent("exploit")); got != "exploit" {
		t.Fatalf("phase = %q", got)
	}
	if got := phaseOfIntent(&db.Node{Payload: json.RawMessage(`{"summary":"x"}`)}); got != "" {
		t.Fatalf("missing phase = %q", got)
	}
	if got := phaseOfIntent(&db.Node{Payload: json.RawMessage(`{not json`)}); got != "" {
		t.Fatalf("invalid json = %q", got)
	}
	if got := phaseOfIntent(nil); got != "" {
		t.Fatalf("nil = %q", got)
	}
}

func TestBlockIntentWithReason(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "phase-block.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	task, err := d.CreateTask("block", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	store := d.Exploration(task.ExplorationID)
	id, err := store.AddNode(db.KindIntent, map[string]any{"summary": "x", "phase": "exploit"}, 5, "open", "planner", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetIntentBlockedReason(id, "阶段 agent 未启用"); err != nil {
		t.Fatal(err)
	}
	n, err := store.GetNode(id)
	if err != nil || n == nil {
		t.Fatalf("get node: %v", err)
	}
	if n.State != "blocked" || n.BlockedReason != "阶段 agent 未启用" {
		t.Fatalf("node = %s / %q", n.State, n.BlockedReason)
	}
}

func TestEngineRoutesIntentToPhaseWorker(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return true }
	defer func() { agent.PhaseAgentsEnabled = old }()

	fallback := &agent.Worker{}
	phaseWorker := &agent.Worker{}
	e := NewEngine(nil)
	var gotPhase string
	var gotSlot WorkerSlot
	e.SetWorkerIntentResolver(func(_ *Task, slot WorkerSlot, intent *db.Node) (*agent.Worker, error) {
		gotPhase = phaseOfIntent(intent)
		gotSlot = slot
		return phaseWorker, nil
	})
	slot := WorkerSlot{Name: "work#1", ProfileID: 7}
	worker, phase, usedFallback, err := e.resolveIntentWorker(&Task{}, slot, phaseTestIntent("exploit"), fallback)
	if err != nil {
		t.Fatal(err)
	}
	if worker != phaseWorker || phase != "exploit" || usedFallback {
		t.Fatalf("worker/phase/fallback = %p/%q/%v", worker, phase, usedFallback)
	}
	if gotPhase != "exploit" || gotSlot.ProfileID != 7 {
		t.Fatalf("resolver saw phase=%q slot=%+v", gotPhase, gotSlot)
	}
}

func TestEngineFallsBackWhenPhaseAgentDisabled(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return true }
	defer func() { agent.PhaseAgentsEnabled = old }()

	fallback := &agent.Worker{}
	e := NewEngine(nil)
	e.SetWorkerIntentResolver(func(*Task, WorkerSlot, *db.Node) (*agent.Worker, error) { return nil, nil })
	worker, phase, usedFallback, err := e.resolveIntentWorker(&Task{}, WorkerSlot{Name: "work#1"}, phaseTestIntent("lateral"), fallback)
	if err != nil {
		t.Fatal(err)
	}
	if worker != fallback || phase != "lateral" || !usedFallback {
		t.Fatalf("worker/phase/fallback = %p/%q/%v", worker, phase, usedFallback)
	}
}

func TestEngineStrictBlocksWhenPhaseAgentDisabled(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return true }
	defer func() { agent.PhaseAgentsEnabled = old }()

	e := NewEngine(nil)
	e.SetPhaseStrictResolver(func() bool { return true })
	e.SetWorkerIntentResolver(func(*Task, WorkerSlot, *db.Node) (*agent.Worker, error) { return nil, nil })
	worker, phase, _, err := e.resolveIntentWorker(&Task{}, WorkerSlot{Name: "work#1"}, phaseTestIntent("privesc"), &agent.Worker{})
	if err == nil || worker != nil || phase != "privesc" {
		t.Fatalf("worker/phase/err = %p/%q/%v", worker, phase, err)
	}
}

func TestEngineIgnoresPhaseWhenDisabled(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return false }
	defer func() { agent.PhaseAgentsEnabled = old }()

	called := false
	e := NewEngine(nil)
	e.SetWorkerIntentResolver(func(*Task, WorkerSlot, *db.Node) (*agent.Worker, error) {
		called = true
		return &agent.Worker{}, nil
	})
	fallback := &agent.Worker{}
	worker, phase, usedFallback, err := e.resolveIntentWorker(&Task{}, WorkerSlot{Name: "work#1"}, phaseTestIntent("exploit"), fallback)
	if err != nil {
		t.Fatal(err)
	}
	if called {
		t.Fatal("resolver called while phase agents disabled")
	}
	if worker != fallback || phase != "" || usedFallback {
		t.Fatalf("worker/phase/fallback = %p/%q/%v", worker, phase, usedFallback)
	}
}

func TestPinnedSlotUsesPhaseWorker(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return true }
	defer func() { agent.PhaseAgentsEnabled = old }()

	phaseWorker := &agent.Worker{}
	e := NewEngine(nil)
	var got WorkerSlot
	e.SetWorkerIntentResolver(func(_ *Task, slot WorkerSlot, _ *db.Node) (*agent.Worker, error) {
		got = slot
		return phaseWorker, nil
	})
	worker, _, _, err := e.resolveIntentWorker(&Task{}, WorkerSlot{Name: "work#2", ProfileID: 12}, phaseTestIntent("recon"), &agent.Worker{})
	if err != nil {
		t.Fatal(err)
	}
	if worker != phaseWorker || got.ProfileID != 12 || got.Name != "work#2" {
		t.Fatalf("worker=%p slot=%+v", worker, got)
	}
}
