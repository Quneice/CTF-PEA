package agent

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func newIntentTestToolSet(t *testing.T, worker string, allowCleanup bool) (*db.DB, *ToolSet) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "intent-phase.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	task, err := d.CreateTask("intent phase", "goal", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	ts := NewToolSet(d.Exploration(task.ExplorationID), worker)
	ts.SetTaskID(task.ID)
	ts.allowCleanupPhase = allowCleanup
	return d, ts
}

func callAddIntent(t *testing.T, ts *ToolSet, payload any) string {
	t.Helper()
	raw, _ := json.Marshal(payload)
	res, err := ts.addIntent().Call(context.Background(), raw, nil)
	if err != nil {
		t.Fatalf("add_intent call: %v", err)
	}
	return res.Flatten()
}

func intentIDFromText(t *testing.T, text string) int64 {
	t.Helper()
	const prefix = "intent created: "
	if !strings.HasPrefix(text, prefix) {
		t.Fatalf("unexpected add_intent result: %q", text)
	}
	id, err := strconv.ParseInt(strings.TrimSpace(strings.TrimPrefix(text, prefix)), 10, 64)
	if err != nil {
		t.Fatalf("parse intent id %q: %v", text, err)
	}
	return id
}

func TestAddIntentStoresPhase(t *testing.T) {
	d, ts := newIntentTestToolSet(t, "planner", false)
	id := intentIDFromText(t, callAddIntent(t, ts, map[string]any{"summary": "scan", "phase": "recon"}))
	var payload, origin string
	if err := d.QueryRow(`SELECT payload, origin FROM exploration_nodes WHERE id=?1`, id).Scan(&payload, &origin); err != nil {
		t.Fatal(err)
	}
	var p map[string]any
	if err := json.Unmarshal([]byte(payload), &p); err != nil {
		t.Fatal(err)
	}
	if p["phase"] != "recon" {
		t.Fatalf("payload phase = %v (%s)", p["phase"], payload)
	}
	if origin != "planner" {
		t.Fatalf("origin = %q", origin)
	}
}

func TestAddIntentRejectsUnknownPhase(t *testing.T) {
	d, ts := newIntentTestToolSet(t, "planner", false)
	text := callAddIntent(t, ts, map[string]any{"summary": "bad", "phase": "foo"})
	if !strings.Contains(text, "phase") {
		t.Fatalf("expected phase error, got %q", text)
	}
	var n int
	if err := d.QueryRow(`SELECT count(*) FROM exploration_nodes WHERE kind='intent'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("invalid phase created %d intents", n)
	}
}

func TestAddIntentStoresWorkerOrigin(t *testing.T) {
	d, planner := newIntentTestToolSet(t, "planner", false)
	pid := intentIDFromText(t, callAddIntent(t, planner, map[string]any{"summary": "p"}))
	humanDB, human := newIntentTestToolSet(t, "human", true)
	hid := intentIDFromText(t, callAddIntent(t, human, map[string]any{"summary": "h"}))
	var origin string
	if err := d.QueryRow(`SELECT origin FROM exploration_nodes WHERE id=?1`, pid).Scan(&origin); err != nil {
		t.Fatal(err)
	}
	if origin != "planner" {
		t.Fatalf("planner origin = %q", origin)
	}
	if err := humanDB.QueryRow(`SELECT origin FROM exploration_nodes WHERE id=?1`, hid).Scan(&origin); err != nil {
		t.Fatal(err)
	}
	if origin != "human" {
		t.Fatalf("human origin = %q", origin)
	}
}

func TestPlannerCannotCreateCleanupIntent(t *testing.T) {
	_, planner := newIntentTestToolSet(t, "planner", false)
	text := callAddIntent(t, planner, map[string]any{"summary": "cleanup", "phase": "cleanup"})
	if !strings.Contains(strings.ToLower(text), "cleanup") {
		t.Fatalf("expected cleanup guard, got %q", text)
	}
	_, human := newIntentTestToolSet(t, "human", true)
	if text := callAddIntent(t, human, map[string]any{"summary": "cleanup", "phase": "cleanup"}); !strings.HasPrefix(text, "intent created: ") {
		t.Fatalf("human cleanup intent rejected: %q", text)
	}
}

func TestAddIntentRejectsPhaseWhenDisabled(t *testing.T) {
	old := PhaseAgentsEnabled
	PhaseAgentsEnabled = func() bool { return false }
	defer func() { PhaseAgentsEnabled = old }()
	_, ts := newIntentTestToolSet(t, "planner", false)
	text := callAddIntent(t, ts, map[string]any{"summary": "scan", "phase": "recon"})
	if !strings.Contains(text, "阶段调度") && !strings.Contains(text, "phase") {
		t.Fatalf("expected disabled-phase error, got %q", text)
	}
}

func TestPlannerPromptIncludesPhaseGuidance(t *testing.T) {
	oldPrompt, oldPhase := PromptOverride, PhaseAgentsEnabled
	PromptOverride = nil
	defer func() { PromptOverride, PhaseAgentsEnabled = oldPrompt, oldPhase }()

	PhaseAgentsEnabled = func() bool { return true }
	with := plannerSystem("goal", "data", "work")
	if !strings.Contains(with, "exploit 必须锚定 confirmed finding/observed fact") {
		t.Fatalf("phase guidance missing with feature on")
	}
	PhaseAgentsEnabled = func() bool { return false }
	without := plannerSystem("goal", "data", "work")
	if strings.Contains(without, "阶段调度") {
		t.Fatalf("phase guidance leaked when feature off")
	}
}
