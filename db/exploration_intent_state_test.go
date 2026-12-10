package db

import "testing"

// TestStopOpenIntentsLeavesRunningWorkAlone 证明目标达成收尾只清理未领取的
// open 意图，不会把仍在跑的 running 意图误标 stopped。
func TestStopOpenIntentsLeavesRunningWorkAlone(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("intent state test", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	es := d.Exploration(tk.ExplorationID)

	openID, err := es.AddNode(KindIntent, map[string]any{"summary": "open"}, 1, "open", "planner", nil)
	if err != nil {
		t.Fatal(err)
	}
	runningID, err := es.AddNode(KindIntent, map[string]any{"summary": "running"}, 1, "running", "planner", nil)
	if err != nil {
		t.Fatal(err)
	}
	doneID, err := es.AddNode(KindIntent, map[string]any{"summary": "done"}, 1, "done", "planner", nil)
	if err != nil {
		t.Fatal(err)
	}

	if active, err := es.HasRunningIntent(); err != nil || !active {
		t.Fatalf("HasRunningIntent = %v, %v; want true", active, err)
	}
	n, err := es.StopOpenIntents()
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("StopOpenIntents stopped %d, want 1", n)
	}
	for id, want := range map[int64]string{openID: "stopped", runningID: "running", doneID: "done"} {
		node, err := es.GetNode(id)
		if err != nil || node == nil {
			t.Fatalf("get node %d: %v", id, err)
		}
		if node.State != want {
			t.Fatalf("node %d state = %q, want %q", id, node.State, want)
		}
	}
}
