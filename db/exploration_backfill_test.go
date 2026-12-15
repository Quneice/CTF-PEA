package db

import "testing"

func TestBackfillOrphanExplorationEdges(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	task, err := d.CreateTask("orphan backfill", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.DeleteTask(task.ID) }()

	ts := d.Exploration(task.ExplorationID)
	origin, err := ts.OriginFactID()
	if err != nil || origin <= 0 {
		t.Fatalf("origin = %d, %v", origin, err)
	}
	factID, err := ts.AddNode(KindFact, map[string]any{"summary": "orphan fact"}, 5, "confirmed", "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	findingID, err := ts.AddNode(KindFinding, map[string]any{"name": "orphan finding"}, 5, "confirmed", "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	intentID, err := ts.AddNode(KindIntent, map[string]any{"summary": "orphan intent"}, 5, "open", "test", nil)
	if err != nil {
		t.Fatal(err)
	}
	goalID, err := ts.AddNode(KindGoal, map[string]any{"text": "orphan goal"}, 0, "open", "test", nil)
	if err != nil {
		t.Fatal(err)
	}

	// Open() seeds the one-shot flag on an empty DB; clear it so this fixture can
	// exercise the backfill against the nodes above.
	if _, err := d.Exec(`DELETE FROM settings WHERE key=?1`, orphanExplorationEdgesBackfillKey); err != nil {
		t.Fatal(err)
	}
	n, err := d.BackfillOrphanExplorationEdges()
	if err != nil {
		t.Fatal(err)
	}
	if n < 4 {
		t.Fatalf("backfilled %d edges, want at least 4", n)
	}
	want := map[[2]int64]string{
		{origin, factID}:    RelDerivedFrom,
		{origin, findingID}: RelDerivedFrom,
		{origin, intentID}:  RelDerivedFrom,
		{origin, goalID}:    RelSpawns,
	}
	edges, err := ts.Edges(100)
	if err != nil {
		t.Fatal(err)
	}
	got := make(map[[2]int64]string, len(edges))
	for _, e := range edges {
		got[[2]int64{e.From, e.To}] = e.Rel
	}
	for pair, rel := range want {
		if got[pair] != rel {
			t.Fatalf("missing edge %v->%v rel=%s; edges=%+v", pair[0], pair[1], rel, edges)
		}
	}

	// The flag makes it one-shot; a second call must not add duplicates.
	again, err := d.BackfillOrphanExplorationEdges()
	if err != nil {
		t.Fatal(err)
	}
	if again != 0 {
		t.Fatalf("second backfill = %d, want 0", again)
	}
	edges2, err := ts.Edges(100)
	if err != nil {
		t.Fatal(err)
	}
	if len(edges2) != len(edges) {
		t.Fatalf("edge count changed on second run: %d -> %d", len(edges), len(edges2))
	}
}
