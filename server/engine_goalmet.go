package server

import (
	"fmt"
	"log"
	"time"

	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

const (
	// defaultGoalMetGrace is how long a worker may keep running after the planner
	// proves all goals. Deep exploit chains (upload bypass, blind injection timing,
	// race conditions) need dozens of tool turns; cutting them off at the moment a
	// different goal is proved throws away the most valuable part of the run.
	defaultGoalMetGrace = 3 * time.Minute
	goalMetDrainPoll    = 500 * time.Millisecond
	// goalMetHardGrace bounds the wait after the grace deadline. At that point the
	// in-flight runs are cancelled; this gives their settlement writes a short
	// window before the task is finalized anyway.
	goalMetHardGrace = 30 * time.Second
)

// waitForGoalMetDrain blocks until no intent is still running, or until abort
// (pause/delete) is requested. If running work outlives grace, hardCancel is
// invoked once and the function waits up to hardGrace for the work to settle.
//
// Returns true when the caller may finalize the task as done; false when the
// drain was aborted (pause/delete) and the task state must be left alone.
func waitForGoalMetDrain(running func() (bool, error), abort func() bool, grace, poll, hardGrace time.Duration, hardCancel func()) bool {
	if poll <= 0 {
		poll = 50 * time.Millisecond
	}
	deadline := time.Now().Add(grace)
	for {
		if abort() {
			return false
		}
		if active, err := running(); err == nil && !active {
			return true
		}
		if !time.Now().Before(deadline) {
			break
		}
		time.Sleep(poll)
	}
	if abort() {
		return false
	}
	hardCancel()
	hardDeadline := time.Now().Add(hardGrace)
	for {
		if abort() {
			return false
		}
		if active, err := running(); err == nil && !active {
			return true
		}
		if !time.Now().Before(hardDeadline) {
			return true
		}
		time.Sleep(poll)
	}
}

func (e *Engine) isGoalMet(taskID string) bool {
	_, ok := e.goalMet.Load(taskID)
	return ok
}

// markGoalMet switches the task into a draining state instead of immediately
// cancelling every worker. New intents are not claimed (plannerLoop and
// workerLoop check isGoalMet); currently running intents continue until they
// finish or the grace window expires.
func (e *Engine) markGoalMet(t *Task) {
	if t == nil || t.Store == nil {
		return
	}
	if _, loaded := e.goalMet.LoadOrStore(t.ID, struct{}{}); loaded {
		return
	}
	grace := e.goalMetGrace
	if grace <= 0 {
		grace = defaultGoalMetGrace
	}
	e.emitActivity(t, db.Activity{Worker: "system", Kind: "text",
		Summary: fmt.Sprintf("目标已达成：停止派发新意图，等待在跑意图自然收尾（宽限 %s）", grace)})
	go func() {
		drained := waitForGoalMetDrain(
			func() (bool, error) { return t.Store.HasRunningIntent() },
			func() bool { return e.IsPaused(t.ID) || e.IsDeleting(t.ID) },
			grace, goalMetDrainPoll, goalMetHardGrace,
			func() {
				e.emitActivity(t, db.Activity{Worker: "system", Kind: "text",
					Summary: "目标达成后仍有意图在跑，已超过宽限，执行硬取消"})
				e.cancelExec(t.ID, agent.AbortGoalMet)
			},
		)
		if !drained {
			// Paused or deleted: leave the task in the user's chosen state. A pause
			// already cleared goalMet, so resuming re-enters normal planning.
			return
		}
		if !e.isGoalMet(t.ID) {
			return // paused/resumed while the drain was finishing
		}
		// Open intents were never claimed (workers stop claiming once goalMet); drop
		// them so they cannot reappear as active work on a later resume.
		if n, err := t.Store.StopOpenIntents(); err != nil {
			log.Printf("[goalmet] task %s 停止未领取意图失败: %v", t.ID, err)
		} else if n > 0 {
			e.emitActivity(t, db.Activity{Worker: "system", Kind: "text",
				Summary: fmt.Sprintf("目标已达成，%d 条未领取意图不再执行", n)})
		}
		won, err := e.m.SetTaskStatusGuarded(t.ID, "done")
		if err != nil {
			log.Printf("[goalmet] task %s 落 done 失败: %v", t.ID, err)
			e.goalMet.Delete(t.ID)
			return
		}
		if won {
			e.emitActivity(t, db.Activity{Worker: "system", Kind: "text",
				Summary: "目标已达成，在跑意图已收尾，任务结束"})
		}
		e.goalMet.Delete(t.ID)
	}()
}
