package agent

import (
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

// A chat agent has a task context but no current intent. Its facts must still
// attach to the exploration's origin, otherwise the graph tab renders floating
// cards with no chain.
func TestRecordFactWithoutIntentLinksToOrigin(t *testing.T) {
	d := testDB(t)
	defer d.Close()
	task, err := d.CreateTask("edge fallback", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.DeleteTask(task.ID) }()

	ts := d.Exploration(task.ExplorationID)
	origin, err := ts.OriginFactID()
	if err != nil || origin <= 0 {
		t.Fatalf("origin fact = %d, %v", origin, err)
	}
	tools := NewToolSet(ts, "chat")
	id, err := tools.recordOneFact(factItem{Summary: "chat observation"}, 0)
	if err != nil {
		t.Fatal(err)
	}
	edges, err := ts.Edges(100)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range edges {
		if e.From == origin && e.To == id && e.Rel == db.RelDerivedFrom {
			return
		}
	}
	t.Fatalf("missing origin edge origin=%d fact=%d: %+v", origin, id, edges)
}
