package agent

import "testing"

// A zero-value Planner is used by tests and lightweight callers. todoFor must
// still return a usable store instead of panicking on a nil map.
func TestTodoForOnZeroPlannerInitializesMap(t *testing.T) {
	var p Planner
	store := p.todoFor(7)
	if store == nil {
		t.Fatal("todoFor returned nil")
	}
	if again := p.todoFor(7); again != store {
		t.Fatal("todoFor did not reuse the task's store")
	}
}
