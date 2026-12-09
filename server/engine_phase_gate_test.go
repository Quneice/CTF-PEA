package server

import (
	"path/filepath"
	"strconv"
	"testing"

	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

func newPhaseGateTest(t *testing.T) (*Engine, *Task, *db.DB) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "phase-gate.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	row, err := d.CreateTask("phase gate", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{pg: d, assets: d.Assets()}
	task := &Task{ID: strconv.FormatInt(row.ID, 10), ExpID: row.ExplorationID, Store: d.Exploration(row.ExplorationID)}
	return NewEngine(m), task, d
}

func addPhaseIntent(t *testing.T, task *Task, phase, origin string) *db.Node {
	t.Helper()
	id, err := task.Store.AddNode(db.KindIntent, map[string]any{"summary": "test", "phase": phase}, 5, "open", origin, nil)
	if err != nil {
		t.Fatal(err)
	}
	n, err := task.Store.GetNode(id)
	if err != nil || n == nil {
		t.Fatalf("get intent: %v", err)
	}
	return n
}

func TestExploitRequiresConfirmedFindingOrObservedFact(t *testing.T) {
	e, task, _ := newPhaseGateTest(t)
	intent := addPhaseIntent(t, task, "exploit", "planner")
	if err := e.checkPhasePreconditions(task, intent); err == nil {
		t.Fatal("exploit without parent accepted")
	}
	// inferred fact is not enough
	inferredID, inferredErr := task.Store.AddNode(db.KindFact, map[string]any{"summary": "guess", "confidence": "inferred"}, 5, "confirmed", "planner", nil)
	if inferredErr != nil {
		t.Fatal(inferredErr)
	}
	_ = task.Store.Link(inferredID, db.RelDerivedFrom, intent.ID)
	if err := e.checkPhasePreconditions(task, intent); err == nil {
		t.Fatal("inferred fact accepted for exploit")
	}
	// observed fact is enough
	observedID, observedErr := task.Store.AddNode(db.KindFact, map[string]any{"summary": "seen", "confidence": "observed"}, 5, "confirmed", "planner", nil)
	if observedErr != nil {
		t.Fatal(observedErr)
	}
	_ = task.Store.Link(observedID, db.RelDerivedFrom, intent.ID)
	if err := e.checkPhasePreconditions(task, intent); err != nil {
		t.Fatalf("observed fact rejected: %v", err)
	}
	// a finding is also enough
	finding := addPhaseIntent(t, task, "exploit", "planner")
	findingID, findingErr := task.Store.AddNode(db.KindFinding, map[string]any{"summary": "vuln"}, 5, "confirmed", "planner", nil)
	if findingErr != nil {
		t.Fatal(findingErr)
	}
	_ = task.Store.Link(findingID, db.RelDerivedFrom, finding.ID)
	if err := e.checkPhasePreconditions(task, finding); err != nil {
		t.Fatalf("finding rejected: %v", err)
	}
}

func TestPrivescRequiresActiveAccess(t *testing.T) {
	e, task, d := newPhaseGateTest(t)
	intent := addPhaseIntent(t, task, "privesc", "planner")
	if err := e.checkPhasePreconditions(task, intent); err == nil {
		t.Fatal("privesc without access accepted")
	}
	assetID, err := d.Assets().UpsertIP(db.UpsertIPReq{IP: "10.8.0.5", TaskID: 0})
	if err != nil {
		t.Fatal(err)
	}
	taskNum, _ := strconv.ParseInt(task.ID, 10, 64)
	if _, err := d.Assets().Network().UpsertHostAccess(db.HostAccessReq{
		TaskID: taskNum, AssetID: assetID, Kind: "shell", Privilege: "user", Status: "active",
	}); err != nil {
		t.Fatal(err)
	}
	if err := e.checkPhasePreconditions(task, intent); err != nil {
		t.Fatalf("active access rejected: %v", err)
	}
}

func TestLateralRequiresPivotOrAccess(t *testing.T) {
	e, task, d := newPhaseGateTest(t)
	intent := addPhaseIntent(t, task, "lateral", "planner")
	if err := e.checkPhasePreconditions(task, intent); err == nil {
		t.Fatal("lateral without pivot/access accepted")
	}
	taskNum, _ := strconv.ParseInt(task.ID, 10, 64)
	if _, err := d.Assets().Network().CreatePivot(db.PivotReq{TaskID: taskNum, Kind: "socks5"}); err != nil {
		t.Fatal(err)
	}
	if err := e.checkPhasePreconditions(task, intent); err != nil {
		t.Fatalf("active pivot rejected: %v", err)
	}
}

func TestCleanupRequiresHumanAndApproval(t *testing.T) {
	e, task, d := newPhaseGateTest(t)
	planner := addPhaseIntent(t, task, "cleanup", "planner")
	if err := e.checkPhasePreconditions(task, planner); err == nil {
		t.Fatal("planner-origin cleanup accepted")
	}
	human := addPhaseIntent(t, task, "cleanup", "human")
	if err := e.checkPhasePreconditions(task, human); err == nil {
		t.Fatal("unapproved cleanup accepted")
	}
	taskNum, _ := strconv.ParseInt(task.ID, 10, 64)
	if err := d.SetTaskCleanupApproved(taskNum, true); err != nil {
		t.Fatal(err)
	}
	if err := e.checkPhasePreconditions(task, human); err != nil {
		t.Fatalf("approved cleanup rejected: %v", err)
	}
	if err := e.checkPhasePreconditions(task, human); err == nil {
		t.Fatal("cleanup approval was not one-shot")
	}
}

func TestPhaseGateDisabledSkipsChecks(t *testing.T) {
	e, task, d := newPhaseGateTest(t)
	if err := d.SetSetting("phase_preconditions_enabled", "false"); err != nil {
		t.Fatal(err)
	}
	intent := addPhaseIntent(t, task, "exploit", "planner")
	if err := e.checkPhasePreconditions(task, intent); err != nil {
		t.Fatalf("phase gate disabled but check failed: %v", err)
	}
}

func TestExploitGateSeesInheritedParentKnowledge(t *testing.T) {
	e, task, d := newPhaseGateTest(t)
	source, err := d.CreateTask("source task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	sourceStore := d.Exploration(source.ExplorationID)
	findingID, err := sourceStore.AddNode(db.KindFinding, map[string]any{"summary": "inherited vuln"}, 5, "confirmed", "worker", nil)
	if err != nil {
		t.Fatal(err)
	}
	taskNum, _ := strconv.ParseInt(task.ID, 10, 64)
	if _, err := d.Exec(`INSERT INTO task_relations(task_id, source_task_id) VALUES (?1, ?2)`, taskNum, source.ID); err != nil {
		t.Fatal(err)
	}
	intent := addPhaseIntent(t, task, "exploit", "planner")
	if err := task.Store.Link(findingID, db.RelDerivedFrom, intent.ID); err != nil {
		t.Fatal(err)
	}
	if err := e.checkPhasePreconditions(task, intent); err != nil {
		t.Fatalf("inherited finding rejected: %v", err)
	}
}

func TestPhaseGateOffWhenPhaseAgentsDisabled(t *testing.T) {
	old := agent.PhaseAgentsEnabled
	agent.PhaseAgentsEnabled = func() bool { return false }
	defer func() { agent.PhaseAgentsEnabled = old }()
	e, task, _ := newPhaseGateTest(t)
	if err := e.checkPhasePreconditions(task, addPhaseIntent(t, task, "exploit", "planner")); err != nil {
		t.Fatalf("exploit gate ran while phase agents disabled: %v", err)
	}
	if err := e.checkPhasePreconditions(task, addPhaseIntent(t, task, "cleanup", "planner")); err != nil {
		t.Fatalf("cleanup gate ran while phase agents disabled: %v", err)
	}
}
