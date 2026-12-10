package server

import (
	"sync/atomic"
	"testing"
	"time"
)

// TestWaitForGoalMetDrainWaitsForRunningIntents 证明目标达成后不会立即取消
// 在跑的 worker：只要运行中的意图还在，就先等它自然结束。
func TestWaitForGoalMetDrainWaitsForRunningIntents(t *testing.T) {
	var running atomic.Bool
	running.Store(true)
	var cancelled atomic.Bool

	go func() {
		time.Sleep(40 * time.Millisecond)
		running.Store(false)
	}()

	drained := waitForGoalMetDrain(
		func() (bool, error) { return running.Load(), nil },
		func() bool { return false },
		2*time.Second, 5*time.Millisecond, 20*time.Millisecond,
		func() { cancelled.Store(true) },
	)
	if !drained {
		t.Fatal("expected drain to finish once running intents are gone")
	}
	if cancelled.Load() {
		t.Fatal("must not hard-cancel a worker that finishes inside the grace window")
	}
}

// TestWaitForGoalMetDrainHardCancelsAfterGrace 证明超过宽限期后仍会硬取消，
// 避免一个卡死的 worker 让任务永远停在收尾态。
func TestWaitForGoalMetDrainHardCancelsAfterGrace(t *testing.T) {
	var cancelled atomic.Bool
	start := time.Now()
	drained := waitForGoalMetDrain(
		func() (bool, error) { return true, nil },
		func() bool { return false },
		30*time.Millisecond, 5*time.Millisecond, 30*time.Millisecond,
		func() { cancelled.Store(true) },
	)
	if !drained {
		t.Fatal("expected drain to finish after the hard-cancel window")
	}
	if !cancelled.Load() {
		t.Fatal("expected a hard cancel after the grace window")
	}
	if elapsed := time.Since(start); elapsed < 30*time.Millisecond {
		t.Fatalf("hard cancel fired too early: %v", elapsed)
	}
}

// TestWaitForGoalMetDrainHardCancelThenDrain 证明硬取消后运行中的意图一旦退出，
// 收尾会立即完成，而不是等满整个硬取消窗口。
func TestWaitForGoalMetDrainHardCancelThenDrain(t *testing.T) {
	var running atomic.Bool
	running.Store(true)
	var cancelled atomic.Bool
	start := time.Now()

	drained := waitForGoalMetDrain(
		func() (bool, error) { return running.Load(), nil },
		func() bool { return false },
		20*time.Millisecond, 5*time.Millisecond, 2*time.Second,
		func() {
			cancelled.Store(true)
			running.Store(false)
		},
	)
	if !drained {
		t.Fatal("expected drain to finish")
	}
	if !cancelled.Load() {
		t.Fatal("expected a hard cancel")
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("drain waited too long after cancel: %v", elapsed)
	}
}

// TestWaitForGoalMetDrainAbortsWhenPaused 证明用户暂停/删除任务时收尾会让位，
// 不会把任务强行标成 done。
func TestWaitForGoalMetDrainAbortsWhenPaused(t *testing.T) {
	var cancelled atomic.Bool
	drained := waitForGoalMetDrain(
		func() (bool, error) { return true, nil },
		func() bool { return true },
		20*time.Millisecond, 5*time.Millisecond, 20*time.Millisecond,
		func() { cancelled.Store(true) },
	)
	if drained {
		t.Fatal("paused/deleting task must not be finalized as done")
	}
	if cancelled.Load() {
		t.Fatal("paused/deleting task must not be force-cancelled by goal-met drain")
	}
}
