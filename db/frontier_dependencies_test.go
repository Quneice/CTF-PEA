package db

import "testing"

// TestBlockDependentIntentsCascadesOnFailure proves a failed chain step blocks
// its waiters transitively, instead of leaving them open forever (which would
// keep the task alive with no runnable work).
func TestBlockDependentIntentsCascadesOnFailure(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("block dependent intents", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)

	a, err := es.AddIntent(map[string]any{"summary": "A"}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}
	b, err := es.AddIntent(map[string]any{"summary": "B", "depends_on": []int64{a}}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}
	c, err := es.AddIntent(map[string]any{"summary": "C", "depends_on": []int64{b}}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}
	if err := es.SetIntentState(a, "blocked"); err != nil {
		t.Fatal(err)
	}
	n, err := es.BlockDependentIntents()
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("blocked %d dependents, want 2 (transitive)", n)
	}
	for id, want := range map[int64]string{b: "blocked", c: "blocked"} {
		node, err := es.GetNode(id)
		if err != nil || node == nil {
			t.Fatalf("get node %d: %v", id, err)
		}
		if node.State != want {
			t.Fatalf("node %d state = %q, want %q", id, node.State, want)
		}
	}
	if fr, _ := es.Frontier(10); len(fr) != 0 {
		t.Fatalf("frontier = %v, want none", fr)
	}
}

// TestFrontierHonorsIntentDependencies proves a serial exploit chain can be
// expressed as a graph: B depends_on A and is only claimable once A is done; C
// depends_on B likewise. Open-but-waiting intents remain visible via OpenIntents.
func TestFrontierHonorsIntentDependencies(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("frontier dependencies", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)

	a, err := es.AddIntent(map[string]any{"summary": "discover upload"}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}
	b, err := es.AddIntent(map[string]any{"summary": "bypass upload", "depends_on": []int64{a}}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}
	c, err := es.AddIntent(map[string]any{"summary": "get shell", "depends_on": []int64{b}}, 5, nil, "planner")
	if err != nil {
		t.Fatal(err)
	}

	frontierIDs := func() []int64 {
		fr, err := es.Frontier(10)
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]int64, 0, len(fr))
		for _, n := range fr {
			ids = append(ids, n.ID)
		}
		return ids
	}
	if got := frontierIDs(); len(got) != 1 || got[0] != a {
		t.Fatalf("initial frontier = %v, want [%d]", got, a)
	}
	if all, err := es.OpenIntents(10); err != nil || len(all) != 3 {
		t.Fatalf("OpenIntents = %v, %v; want all 3 open intents", all, err)
	}

	if err := es.SetIntentState(a, "done"); err != nil {
		t.Fatal(err)
	}
	if got := frontierIDs(); len(got) != 1 || got[0] != b {
		t.Fatalf("frontier after A done = %v, want [%d]", got, b)
	}

	// A failed dependency must not unlock downstream work.
	if err := es.SetIntentState(b, "blocked"); err != nil {
		t.Fatal(err)
	}
	if got := frontierIDs(); len(got) != 0 {
		t.Fatalf("frontier after B blocked = %v, want none", got)
	}
	if err := es.SetIntentState(b, "done"); err != nil {
		t.Fatal(err)
	}
	if got := frontierIDs(); len(got) != 1 || got[0] != c {
		t.Fatalf("frontier after B done = %v, want [%d]", got, c)
	}
}
