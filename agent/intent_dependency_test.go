package agent

import (
	"encoding/json"
	"strconv"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func rawNodeID(id int64) json.RawMessage { return json.RawMessage(strconv.FormatInt(id, 10)) }

// TestAddIntentStoresAndValidatesDependencies proves the planner can express a
// serial chain as data: depends_on is persisted, waiting intents are not in the
// claimable frontier, and non-intent / missing dependencies are rejected.
func TestAddIntentStoresAndValidatesDependencies(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	task, err := d.CreateTask("intent dependencies", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(task.ID)
	es := d.Exploration(task.ExplorationID)
	tools := NewToolSet(es, "planner")
	tools.SetTaskID(task.ID)

	a, err := tools.addOneIntent(intentItem{Summary: "discover upload"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := tools.addOneIntent(intentItem{Summary: "bypass upload", DependsOn: []json.RawMessage{rawNodeID(a)}})
	if err != nil {
		t.Fatal(err)
	}
	if node, _ := es.GetNode(b); node == nil {
		t.Fatal("dependent intent was not created")
	}
	fr, err := es.Frontier(10)
	if err != nil {
		t.Fatal(err)
	}
	if len(fr) != 1 || fr[0].ID != a {
		t.Fatalf("frontier = %v, want only the dependency-free intent %d", fr, a)
	}

	fact, err := es.AddNode(db.KindFact, map[string]any{"summary": "a fact"}, 1, "confirmed", "worker", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tools.addOneIntent(intentItem{Summary: "bad", DependsOn: []json.RawMessage{rawNodeID(fact)}}); err == nil {
		t.Fatal("depending on a fact must be rejected")
	}
	if _, err := tools.addOneIntent(intentItem{Summary: "missing", DependsOn: []json.RawMessage{rawNodeID(999999)}}); err == nil {
		t.Fatal("depending on a missing node must be rejected")
	}

	overview := tools.graphOverviewData()
	ready, _ := overview["open_intents"].([]map[string]any)
	waiting, _ := overview["waiting_intents"].([]map[string]any)
	if len(ready) != 1 || len(waiting) != 1 {
		t.Fatalf("overview ready=%v waiting=%v, want one of each", ready, waiting)
	}
	if deps, ok := waiting[0]["depends_on"]; !ok || deps == nil {
		t.Fatalf("waiting intent is missing depends_on: %+v", waiting[0])
	}
}
