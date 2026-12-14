package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"iter"
	"log"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Autumn-27/norma/llm"
	"github.com/Autumn-27/norma/transcript"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/llmrec"
)

type taskAgentBundle struct {
	runtime        *taskLLMRuntime // goal decomposition runtime
	plannerRuntime *taskLLMRuntime
	workerRuntime  *taskLLMRuntime
	mainRuntime    *taskLLMRuntime
	pl                 *agent.Planner
	wk                 *agent.Worker
	main               *agent.MainAgent
	pinnedWorkers      map[int64]*agent.Worker
	phaseWorkers       map[string]*agent.Worker            // unpinned phase workers
	pinnedPhaseWorkers map[int64]map[string]*agent.Worker // profileID -> phase -> worker
}

type llmAuditProfile struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Format string `json:"format"`
	Model  string `json:"model"`
}

type llmTransitionAudit struct {
	Mode     string           `json:"mode"` // automatic | manual | exhausted
	Reason   string           `json:"reason"`
	Previous *llmAuditProfile `json:"previous,omitempty"`
	Next     *llmAuditProfile `json:"next,omitempty"`
}

type llmActivityMetadata struct {
	LLMTransition llmTransitionAudit `json:"llm_transition"`
}

type taskLLMRuntime struct {
	s            *Server
	taskID       string
	agentKey     string
	pinProfileID *int64
}

type taskLLMError struct {
	taskID         string
	chainExhausted bool
	cause          error
}

func (e *taskLLMError) Error() string {
	if e.chainExhausted {
		return fmt.Sprintf("task %s LLM profile chain exhausted: %v", e.taskID, e.cause)
	}
	return e.cause.Error()
}

func (e *taskLLMError) Unwrap() error { return e.cause }

func isTaskLLMRuntimeError(err error) bool {
	var target *taskLLMError
	return errors.As(err, &target)
}

func isTaskLLMChainExhausted(err error) bool {
	var target *taskLLMError
	return errors.As(err, &target) && target.chainExhausted
}

// isQuotaExhaustedError is intentionally strict. A generic 429, auth error,
// network failure, or 5xx does not rotate providers; the response must explicitly
// identify quota, credits, billing balance, or payment exhaustion.
func isQuotaExhaustedError(err error) bool {
	return err != nil && agent.IsQuotaExhaustedMessage(err.Error())
}

type taskLLMSelection struct {
	task      *Task
	profileID int64
	// healthID is the llm_profiles id this call should be attributed to in the
	// circuit-breaker registry. It is zero for pinned workers, agent bindings and
	// the global provider (the latter two are handled by llmpool), and non-zero for
	// the task's explicit failover chain.
	healthID int64
	revision int64
	provider llm.Provider
	// retry 是这次选中的配置解析出来的重试参数(profile 覆盖 → 全局策略 → 内置默认)。
	// 同 provider 安全窗口重试按它走,所以换了 profile 就换一套重试节奏。
	retry agent.RetryConfig
}

type taskLLMStreamHooks struct {
	current    func() (taskLLMSelection, error)
	exhaust    func(taskLLMSelection, error) (db.TaskLLMTransition, error)
	transition func(taskLLMSelection, db.TaskLLMTransition, error)
	// transient is called after the same-provider retry budget is exhausted on a
	// retryable 5xx/network/429-before-commit failure. Returning true means another
	// healthy profile exists and the caller may replay the request; the hook is
	// responsible for cooling the failed profile so current() picks the fallback.
	transient func(taskLLMSelection, error) bool
	// success clears the profile's transient failure counter.
	success func(taskLLMSelection)
}

// current resolves the provider this role runs on. Pinned workers use only their
// assigned profile; legacy task agents use Agent 绑定 → 任务 LLM 配置链 → 全局/环境配置.
// 绑定优先于任务链：某个角色被显式指定了模型，就一直跑在那个模型上；绑定不存在或
// 构建失败时才降级到任务链，任务链为空时再降级到全局配置。
// 返回的 profile id 只有走任务链时才非零 —— streamTaskLLM 以此判断额度错误是否
// 应该推进任务的故障转移状态（绑定/全局路径不改任务链状态，沿用既有语义）。
func (r *taskLLMRuntime) current() (taskLLMSelection, error) {
	if r.pinProfileID != nil {
		// Pinned worker runtimes are exclusive: resolve their profile before
		// touching bindings or the task failover state. A missing or invalid
		// profile is an error, never an invitation to use another model.
		prov, cfg, ok := r.s.providerForProfile(*r.pinProfileID)
		if !ok {
			return taskLLMSelection{}, fmt.Errorf("LLM profile #%d is missing or invalid", *r.pinProfileID)
		}
		t, _ := r.s.m.Task(r.taskID)
		return taskLLMSelection{task: t, provider: prov, retry: cfg.Retry}, nil
	}
	taskNum, err := parseTaskID(r.taskID)
	if err != nil {
		return taskLLMSelection{}, err
	}
	pt, err := r.s.m.pg.GetTask(taskNum)
	if err != nil {
		return taskLLMSelection{}, err
	}
	if pt == nil {
		return taskLLMSelection{}, fmt.Errorf("task %s not found", r.taskID)
	}
	r.s.syncTaskLLMState(pt)
	t, _ := r.s.m.Task(r.taskID)
	sel := taskLLMSelection{task: t, revision: pt.LLMChainRevision}
	if prov, cfg, ok := r.s.agentBindingProvider(r.agentKey); ok {
		sel.provider, sel.retry = prov, cfg.Retry
		return sel, nil
	}
	if len(pt.LLMProfileIDs) > 0 {
		if pt.ActiveLLMProfileID == nil {
			return sel, &taskLLMError{taskID: r.taskID, chainExhausted: true, cause: errors.New("all selected profiles are quota exhausted")}
		}
		active := *pt.ActiveLLMProfileID
		isOpen := func(int64) bool { return false }
		if r.s.llmHealth != nil {
			isOpen = r.s.llmHealth.IsOpen
		}
		usable := func(id int64) bool {
			_, _, ok := r.s.providerForProfile(id)
			return ok
		}
		id := pickTaskLLMProfile(taskLLMChainForSelection(pt), active, isOpen, usable)
		prov, cfg, ok := r.s.providerForProfile(id)
		if !ok {
			return sel, fmt.Errorf("LLM profile #%d is missing or invalid", id)
		}
		sel.profileID, sel.healthID = id, id
		sel.provider, sel.retry = prov, cfg.Retry
		return sel, nil
	}
	prov, cfg, ok := r.s.globalProvider()
	if !ok {
		return sel, fmt.Errorf("task %s has no available fallback LLM provider", r.taskID)
	}
	sel.provider, sel.retry = prov, cfg.Retry
	return sel, nil
}

// activeCfg resolves the task's currently-active LLM config, mirroring current()'s
// source precedence (agent binding → active chain profile → global). Read-only and
// best-effort: ok=false when nothing resolves, leaving the per-setting fallback to
// the caller. If failover switches profiles, the change takes effect on the next
// agent run (a fresh Session is built per run in captureRun).
func (r *taskLLMRuntime) activeCfg() (agent.Config, bool) {
	if r.pinProfileID != nil {
		_, cfg, ok := r.s.providerForProfile(*r.pinProfileID)
		return cfg, ok
	}
	taskNum, err := parseTaskID(r.taskID)
	if err != nil {
		return agent.Config{}, false
	}
	pt, err := r.s.m.pg.GetTask(taskNum)
	if err != nil || pt == nil {
		return agent.Config{}, false
	}
	if _, cfg, ok := r.s.agentBindingProvider(r.agentKey); ok {
		return cfg, true
	}
	if len(pt.LLMProfileIDs) > 0 && pt.ActiveLLMProfileID != nil {
		if _, cfg, ok := r.s.providerForProfile(*pt.ActiveLLMProfileID); ok {
			return cfg, true
		}
	}
	if _, cfg, ok := r.s.globalProvider(); ok {
		return cfg, true
	}
	return agent.Config{}, false
}

// nonStreaming reports whether the task's currently-active LLM source is set to
// non-streaming. Unresolvable → streaming (false), the safe default.
func (r *taskLLMRuntime) nonStreaming() bool {
	cfg, ok := r.activeCfg()
	return ok && !cfg.Stream
}

// maxTokens returns the currently-active source's per-reply output cap.
// Unresolvable → 0, i.e. send no cap, matching the pre-setting behaviour.
func (r *taskLLMRuntime) maxTokens() int {
	cfg, _ := r.activeCfg() // 未解析出配置时是零值 0
	return cfg.MaxTokens
}

func parseTaskID(id string) (int64, error) {
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid task id %q", id)
	}
	return n, nil
}

// taskLLMChainForSelection returns the profiles eligible for runtime fallback.
// Production tasks carry LLMProfileReadyIDs (quota-exhausted entries excluded);
// manually constructed tasks in older tests may only have LLMProfileIDs, so nil
// falls back to the full list for compatibility.
func taskLLMChainForSelection(pt *db.Task) []int64 {
	if pt == nil {
		return nil
	}
	if pt.LLMProfileReadyIDs != nil {
		return pt.LLMProfileReadyIDs
	}
	return pt.LLMProfileIDs
}

// pickTaskLLMProfile returns the profile the task chain should use now: the
// active profile when its breaker is closed and it is buildable, otherwise the
// first healthy + buildable fallback in chain order. When every candidate is
// cooling or unbuildable it returns the active profile anyway — one probe is
// better than stalling the task forever; the next transient failure simply keeps
// the error path (model_error intent retry) in charge.
func pickTaskLLMProfile(chain []int64, active int64, isOpen func(int64) bool, usable func(int64) bool) int64 {
	if isOpen == nil {
		isOpen = func(int64) bool { return false }
	}
	if usable == nil {
		usable = func(int64) bool { return true }
	}
	seen := make(map[int64]bool, len(chain)+1)
	candidates := make([]int64, 0, len(chain)+1)
	add := func(id int64) {
		if id <= 0 || seen[id] {
			return
		}
		seen[id] = true
		candidates = append(candidates, id)
	}
	add(active)
	for _, id := range chain {
		add(id)
	}
	if active > 0 && !isOpen(active) && usable(active) {
		return active
	}
	for _, id := range candidates {
		if id == active || isOpen(id) || !usable(id) {
			continue
		}
		return id
	}
	if active > 0 && usable(active) {
		return active
	}
	for _, id := range candidates {
		if usable(id) {
			return id
		}
	}
	return active
}

// transientFailover cools the profile whose same-provider retry budget was
// exhausted and reports whether a different healthy profile can take over. It is
// only wired for the task's explicit failover chain; pinned/bound/global
// providers keep their existing exclusive semantics.
func (r *taskLLMRuntime) transientFailover(sel taskLLMSelection, cause error) bool {
	if r.pinProfileID != nil || sel.healthID <= 0 || r.s.llmHealth == nil {
		return false
	}
	if r.s.m == nil || r.s.m.pg == nil {
		return false
	}
	taskNum, err := parseTaskID(r.taskID)
	if err != nil {
		return false
	}
	pt, err := r.s.m.pg.GetTask(taskNum)
	if err != nil || pt == nil || len(pt.LLMProfileIDs) == 0 {
		return false
	}
	if tripped := r.s.llmHealth.Trip(sel.healthID, preview(cause.Error(), 200), true); tripped {
		log.Printf("[task-llm] task %s 配置 #%d 连续重试仍失败，熔断冷却: %v", r.taskID, sel.healthID, cause)
	}
	next := pickTaskLLMProfile(taskLLMChainForSelection(pt), sel.profileID,
		r.s.llmHealth.IsOpen,
		func(id int64) bool { _, _, ok := r.s.providerForProfile(id); return ok })
	if next <= 0 || next == sel.profileID || r.s.llmHealth.IsOpen(next) {
		return false
	}
	log.Printf("[task-llm] task %s 瞬时故障，临时从配置 #%d 降级到 #%d", r.taskID, sel.profileID, next)
	if t, ok := r.s.m.Task(r.taskID); ok && r.s.engine != nil {
		r.s.engine.emitActivity(t, db.Activity{Worker: "system", Kind: "text",
			Summary: fmt.Sprintf("LLM 瞬时故障：配置 #%d 冷却，临时切换备用配置 #%d", sel.profileID, next)})
	}
	return true
}

// streamHooks builds the failover/exhaustion callbacks shared by Stream and
// Complete: how to read the current profile selection, how to mark it quota
// exhausted, and how to emit a failover transition.
func (r *taskLLMRuntime) streamHooks() taskLLMStreamHooks {
	return taskLLMStreamHooks{
		current: r.current,
		exhaust: func(selection taskLLMSelection, cause error) (db.TaskLLMTransition, error) {
			taskNum, _ := parseTaskID(r.taskID)
			transition, err := r.s.m.pg.MarkTaskLLMProfileQuotaExhaustedAtRevision(taskNum, selection.profileID, selection.revision, cause.Error())
			if err != nil {
				return transition, err
			}
			if pt, getErr := r.s.m.pg.GetTask(taskNum); getErr == nil && pt != nil {
				r.s.syncTaskLLMState(pt)
			}
			return transition, nil
		},
		transition: func(selection taskLLMSelection, transition db.TaskLLMTransition, cause error) {
			r.s.emitTaskLLMTransition(selection.task, transition, cause)
		},
		transient: r.transientFailover,
		success: func(selection taskLLMSelection) {
			if r.s.llmHealth != nil && selection.healthID > 0 {
				r.s.llmHealth.Pass(selection.healthID)
			}
		},
	}
}

func (r *taskLLMRuntime) Stream(ctx context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	ctx = llmrec.WithTaskID(ctx, r.taskID)
	return streamTaskLLM(ctx, r.taskID, req, r.streamHooks())
}

// Complete is the non-streaming counterpart of Stream. A non-streaming call is
// atomic — it never delivers partial output — so every failure is safe to retry
// on the same provider or fail over to the next profile without risking
// duplicated model output or tool execution (the "committed" bookkeeping the
// streaming path needs is unnecessary here).
func (r *taskLLMRuntime) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	ctx = llmrec.WithTaskID(ctx, r.taskID)
	return completeTaskLLM(ctx, r.taskID, req, r.streamHooks())
}

func completeTaskLLM(ctx context.Context, taskID string, req llm.CompletionRequest, hooks taskLLMStreamHooks) (llm.Message, string, llm.Usage, error) {
	for {
		selection, err := hooks.current()
		if err != nil {
			return llm.Message{}, "", llm.Usage{}, err
		}
		var (
			msg     llm.Message
			sr      string
			usage   llm.Usage
			callErr error
		)
		// 同 provider 安全窗口重试:非流式调用要么整体成功、要么整体失败,没有
		// 中途已交付输出的问题,所以任何瞬时失败都可原样重试。
		retries, backoffOf := sameProviderRetryPolicy(selection.retry)
		for attempt := 0; ; attempt++ {
			msg, sr, usage, callErr = selection.provider.Complete(ctx, req)
			if callErr != nil && ctx.Err() == nil &&
				attempt < retries && isRetryableStreamError(callErr) {
				backoff := backoffOf(attempt)
				log.Printf("[task-llm] task %s 非流式调用失败,%v 后同 provider 重试 (%d/%d): %v",
					taskID, backoff, attempt+1, retries, callErr)
				if sleepCtx(ctx, backoff) {
					break // 退避期间 ctx 取消 → 停止重试
				}
				continue
			}
			break
		}
		if callErr == nil {
			if hooks.success != nil {
				hooks.success(selection)
			}
			return msg, sr, usage, nil
		}
		if selection.profileID == 0 {
			return llm.Message{}, "", llm.Usage{}, callErr
		}
		// 非额度错误：5xx/网络/429 在重试预算耗尽后进入瞬时降级；其它确定性错误透传。
		if !isQuotaExhaustedError(callErr) {
			if isRetryableStreamError(callErr) && hooks.transient != nil && hooks.transient(selection, callErr) {
				continue // 冷却当前配置，current() 会选下一个健康配置
			}
			return llm.Message{}, "", llm.Usage{}, callErr
		}
		transition, markErr := hooks.exhaust(selection, callErr)
		if markErr != nil {
			return llm.Message{}, "", llm.Usage{}, fmt.Errorf("mark profile quota exhausted after %v: %w", callErr, markErr)
		}
		if transition.Advanced && !transition.Stale && hooks.transition != nil {
			hooks.transition(selection, transition, callErr)
		}
		if !transition.Stale && transition.NextProfileID == nil {
			return llm.Message{}, "", llm.Usage{}, &taskLLMError{taskID: taskID, chainExhausted: transition.ChainExhausted, cause: callErr}
		}
		// 没有任何输出交付给调用方,换下一个 profile 重放同一逻辑请求是安全的。
	}
}

func streamTaskLLM(ctx context.Context, taskID string, req llm.CompletionRequest, hooks taskLLMStreamHooks) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		for {
			selection, err := hooks.current()
			if err != nil {
				yield(llm.StreamEvent{}, err)
				return
			}
			committed := false
			var pending []llm.StreamEvent
			var streamErr error
			retries, backoffOf := sameProviderRetryPolicy(selection.retry)
			// 同 provider 安全窗口重试:committed 之前(还没向调用方交付任何输出)
			// 的瞬时失败可以原样重放,不会重复模型输出或工具执行。committed 之后、
			// ctx 取消、或确定性/额度错误则跳出,交给下方原有的透传/故障转移逻辑。
			for attempt := 0; ; attempt++ {
				committed = false
				pending = nil
				streamErr = nil
				for event, err := range selection.provider.Stream(ctx, req) {
					if err != nil {
						streamErr = err
						break
					}
					if !committed && !streamEventCommitsOutput(event) {
						pending = append(pending, event)
						continue
					}
					if !committed {
						for _, buffered := range pending {
							if !yield(buffered, nil) {
								return
							}
						}
						pending = nil
						committed = true
					}
					if !yield(event, nil) {
						return
					}
				}
				if streamErr != nil && !committed && ctx.Err() == nil &&
					attempt < retries && isRetryableStreamError(streamErr) {
					backoff := backoffOf(attempt)
					log.Printf("[task-llm] task %s 提交前流失败,%v 后同 provider 重试 (%d/%d): %v",
						taskID, backoff, attempt+1, retries, streamErr)
					if sleepCtx(ctx, backoff) {
						break // 退避期间 ctx 取消 → 停止重试
					}
					continue
				}
				break
			}
			if streamErr == nil {
				if hooks.success != nil {
					hooks.success(selection)
				}
				for _, buffered := range pending {
					if !yield(buffered, nil) {
						return
					}
				}
				return
			}
			// profileID=0 means the explicit chain was cleared while this stable task
			// bundle was still in use. Agent/global fallback errors follow the legacy
			// behavior and never mutate task failover state.
			if selection.profileID == 0 {
				for _, buffered := range pending {
					if !yield(buffered, nil) {
						return
					}
				}
				yield(llm.StreamEvent{}, streamErr)
				return
			}
			// 非额度错误：提交前（safe window）的 5xx/网络/429 在重试预算耗尽后
			// 冷却当前配置并重放到下一个健康配置；提交后不能换模型。
			if !isQuotaExhaustedError(streamErr) {
				if !committed && isRetryableStreamError(streamErr) && hooks.transient != nil &&
					hooks.transient(selection, streamErr) {
					continue
				}
				for _, buffered := range pending {
					if !yield(buffered, nil) {
						return
					}
				}
				yield(llm.StreamEvent{}, streamErr)
				return
			}
			transition, markErr := hooks.exhaust(selection, streamErr)
			if markErr != nil {
				cause := fmt.Errorf("mark profile quota exhausted after %v: %w", streamErr, markErr)
				if committed {
					// Output may already have driven tool execution. Report the persistence
					// failure, but classify it as router-handled so the worker does not
					// replay the entire intent and duplicate those side effects.
					yield(llm.StreamEvent{}, &taskLLMError{taskID: taskID, cause: cause})
				} else {
					yield(llm.StreamEvent{}, cause)
				}
				return
			}
			if transition.Advanced && !transition.Stale && hooks.transition != nil {
				hooks.transition(selection, transition, streamErr)
			}
			if committed || (!transition.Stale && transition.NextProfileID == nil) {
				yield(llm.StreamEvent{}, &taskLLMError{taskID: taskID, chainExhausted: transition.ChainExhausted, cause: streamErr})
				return
			}
			// No event reached the caller, so replaying the same logical request on
			// the next profile cannot duplicate model output or tool execution.
		}
	}
}

func streamEventCommitsOutput(event llm.StreamEvent) bool {
	switch event.Type {
	case llm.SETextDelta, llm.SEThinkingDelta, llm.SEToolInputJSON:
		return event.Text != ""
	case llm.SEToolUseStart, llm.SEMessageDelta, llm.SEMessageStop:
		return true
	default:
		return false
	}
}

// 提交前安全窗口内、对同一 provider 的【默认】重试次数。SDK 的 doStream 只重试建连
// 阶段(拿到 200 之前);流一旦开始,中途断流 / overloaded / 流内 429 等瞬时故障会直接
// 冒泡成 model_error,零重试。只要一个 token 都还没交给调用方(!committed),重放
// 完全相同的请求就不会重复模型输出或工具副作用,因此这里补一层同 provider 退避重试,
// 把这类抖动挡在意图整体重跑之前。可被 LLM 配置的重试覆盖/全局重试策略改写。
const sameProviderStreamRetries = 2

// sameProviderRetryBackoff 是第 attempt 次重试前的【默认】退避(0.5s、1s…,上限 4s),
// 与 SDK 的指数梯度同风格但封顶更小,避免拖住 worker 的收尾/取消响应。
// 以变量形式暴露,便于测试将退避置零。
var sameProviderRetryBackoff = func(attempt int) time.Duration {
	return min(500*time.Millisecond*(1<<attempt), 4*time.Second)
}

// sameProviderRetryPolicy 解析这次调用用哪套同 provider 重试参数:配置里设了次数就
// 用配置的(负数 = 关掉这层重试),设了间隔就把指数退避换成固定间隔,两者都没设时
// 与改可配之前逐字节一致。
func sameProviderRetryPolicy(r agent.RetryConfig) (retries int, backoff func(int) time.Duration) {
	retries, backoff = sameProviderStreamRetries, sameProviderRetryBackoff
	if r.StreamAttempts != 0 {
		retries = max(r.StreamAttempts, 0)
	}
	if r.StreamInterval > 0 {
		d := r.StreamInterval
		backoff = func(int) time.Duration { return d }
	}
	return retries, backoff
}

// isRetryableStreamError 判断「提交前的流失败」是否值得在同一 provider 上重放。
// 瞬时的传输中断 / 供应商过载 / 限流会自行恢复,可安全重试;而以下三类不重试:
//   - 额度耗尽:交给 profile 故障转移处理,别在这里白烧重试
//   - 上下文过长:相同请求重放也没用,交给 harness 的 reactive 压缩兜底
//   - 4xx 确定性拒绝(400/401/403/404/422):到哪个 provider 都一样会失败
func isRetryableStreamError(err error) bool {
	if err == nil {
		return false
	}
	if isQuotaExhaustedError(err) {
		return false
	}
	s := strings.ToLower(err.Error())
	if strings.Contains(s, "too long") || strings.Contains(s, "context length") ||
		strings.Contains(s, "context_length") || strings.Contains(s, "maximum context") ||
		strings.Contains(s, "status 413") {
		return false
	}
	for _, code := range []string{"status 400", "status 401", "status 403", "status 404", "status 422"} {
		if strings.Contains(s, code) {
			return false
		}
	}
	// 其余(传输 reset/EOF/timeout、408/429/5xx、流内 error 事件如 anthropic
	// overloaded_error 等)一律视为瞬时,允许重试。
	return true
}

// CompactionWindow mirrors current()'s precedence so the context window always
// matches the provider the role will actually stream on.
func (r *taskLLMRuntime) CompactionWindow() int {
	if r.pinProfileID != nil {
		if _, cfg, ok := r.s.providerForProfile(*r.pinProfileID); ok {
			return cfg.CompactionWindow()
		}
		return (agent.Config{}).CompactionWindow()
	}
	if _, cfg, ok := r.s.agentBindingProvider(r.agentKey); ok {
		return cfg.CompactionWindow()
	}
	taskNum, err := parseTaskID(r.taskID)
	if err != nil {
		return (agent.Config{}).CompactionWindow()
	}
	chain, err := r.s.m.pg.TaskLLMProfiles(taskNum)
	if err != nil {
		return (agent.Config{}).CompactionWindow()
	}
	if len(chain) == 0 {
		if _, cfg, ok := r.s.globalProvider(); ok {
			return cfg.CompactionWindow()
		}
		return (agent.Config{}).CompactionWindow()
	}
	minimum := 0
	for _, entry := range chain {
		if cfg, ok := r.s.loadProfileConfig(entry.ProfileID); ok {
			window := cfg.CompactionWindow()
			if minimum == 0 || window < minimum {
				minimum = window
			}
		}
	}
	if minimum == 0 {
		return (agent.Config{}).CompactionWindow()
	}
	return minimum
}

// agentBindingProvider resolves the profile a role is explicitly bound to
// (agents.llm_profile_id) — the highest-precedence level for task agents. ok=false
// when the role has no binding or the bound profile no longer builds, so callers
// fall through to the task chain. A bound profile stays exclusive unless
// llm_pool_bind_fallback is on, which is what poolForBinding encodes.
func (s *Server) agentBindingProvider(agentKey string) (llm.Provider, agent.Config, bool) {
	id := s.effectiveProfileForAgent(agentKey, nil)
	if id == nil {
		return nil, agent.Config{}, false
	}
	prov, cfg, ok := s.providerForProfile(*id)
	if !ok {
		return nil, agent.Config{}, false
	}
	return s.poolForBinding(*id, prov, cfg), cfg, true
}

// globalProvider returns the process-wide provider (persisted active profile or
// environment config) — the last resort once a role has neither a binding nor a
// task chain.
func (s *Server) globalProvider() (llm.Provider, agent.Config, bool) {
	s.cfgMu.Lock()
	defer s.cfgMu.Unlock()
	if !s.llmOn || s.llmProv == nil {
		return nil, agent.Config{}, false
	}
	return s.llmProv, s.llmCfg, true
}

// taskRuntimeAvailable reports whether every listed role can resolve a provider
// under the runtime precedence in current(): the role's own binding first, then
// the task chain, then global. An exhausted chain is a hard stop for unbound
// roles rather than a silent fall through to global — same as current().
func (s *Server) taskRuntimeAvailable(t *Task, agentKeys ...string) bool {
	if t == nil || len(agentKeys) == 0 {
		return false
	}
	state := t.llmStateSnapshot()
	unboundReady := false
	if len(state.ProfileIDs) > 0 {
		if state.ActiveID != nil {
			_, _, unboundReady = s.providerForProfile(*state.ActiveID)
		}
	} else {
		_, _, unboundReady = s.globalProvider()
	}
	for _, key := range agentKeys {
		if _, _, ok := s.agentBindingProvider(key); ok {
			continue
		}
		if !unboundReady {
			return false
		}
	}
	return true
}

func (s *Server) invalidateTaskAgents() {
	s.taskAgentMu.Lock()
	s.taskAgents = map[string]*taskAgentBundle{}
	s.taskAgentMu.Unlock()
}

// buildTaskWorker assembles one task worker for an agent key (generic worker or
// a phase agent). The runtime supplies the provider and per-run switches.
func (s *Server) buildTaskWorker(t *Task, runtime *taskLLMRuntime, model, agentKey string) *agent.Worker {
	tx := transcript.NewStore(filepath.Join(s.m.dir, "transcripts"))
	wk := agent.NewWorker(runtime, model, s.m.dir, tx, runtime.CompactionWindow(), s.agentMaxTurns(agentKey))
	wk.SetAgentKey(agentKey)
	wk.SetFindingRecorder(s.evidenceStore())
	wk.SetCompactionWindowResolver(runtime.CompactionWindow)
	wk.SetNonStreaming(runtime.nonStreaming) // 按任务当前激活 profile 的流式开关(每轮读)
	wk.SetMaxTokens(runtime.maxTokens)       // 同上,输出上限也跟随当前激活 profile
	wk.SetNoaEnabled(s.m.NoaCompactionEnabled) // 实验功能:noa 上下文压缩(平台级开关,每 run 读)
	wk.SetRunTimeout(time.Duration(s.agentRunSeconds(agentKey)) * time.Second)
	wk.SetProxy(s.m.ProxyAddr(), s.m.ProxyCACert())
	wk.SetProxyProvider(s.m.ProxyAddr)
	wk.SetBashProxy(s.m.AgentBashProxyAddr(), s.m.AgentBashCA())
	wk.SetWebSearch(s.webSearchFor(agentKey))
	wk.SetConstraintInject(s.constraintInjectWorker) // 操作约束注入 worker(可配置,默认开)
	return wk
}

func (s *Server) agentsForTask(t *Task) *taskAgentBundle {
	s.taskAgentMu.Lock()
	defer s.taskAgentMu.Unlock()
	if bundle := s.taskAgents[t.ID]; bundle != nil {
		return bundle
	}
	goalRuntime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: "goals"}
	plannerRuntime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: "planner"}
	workerRuntime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: "worker"}
	mainRuntime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: "mainagent"}
	tx := transcript.NewStore(filepath.Join(s.m.dir, "transcripts"))
	wk := s.buildTaskWorker(t, workerRuntime, "task-router", "worker")
	pl := agent.NewPlanner(plannerRuntime, "task-router", s.m.dir, tx, plannerRuntime.CompactionWindow(), s.agentMaxTurns("planner"))
	pl.SetFindingRecorder(s.evidenceStore())
	pl.SetCompactionWindowResolver(plannerRuntime.CompactionWindow)
	pl.SetNonStreaming(plannerRuntime.nonStreaming)
	pl.SetMaxTokens(plannerRuntime.maxTokens)
	pl.SetNoaEnabled(s.m.NoaCompactionEnabled) // 实验功能:noa 上下文压缩(平台级开关,每 run 读)
	pl.SetKillWork(s.engine.KillWork)
	pl.SetSteerWork(s.engine.SteerWork)
	pl.SetProxy(s.m.ProxyAddr(), s.m.ProxyCACert())
	pl.SetProxyProvider(s.m.ProxyAddr)
	pl.SetBashProxy(s.m.AgentBashProxyAddr(), s.m.AgentBashCA())
	pl.SetWebSearch(s.webSearchFor("planner"))
	pl.SetConstraintInject(s.constraintInjectPlanner) // 操作约束注入 planner(可配置,默认开)
	// cold-digest §7: 冷节点后台压缩。引擎经权威解析器实际驱动的就是这套 per-task planner
	// (agentsForTask),Compactor 必须接在这里。走任务路由的 planner provider(§4:与 agent
	// 同模型,随任务 LLM 链解析),压缩用 Complete 一次性生成 body。
	pl.SetCompactor(agent.NewCompactor(plannerRuntime, "task-router"))
	main := agent.NewMainAgent(mainRuntime, "task-router", s.m.dir, tx, mainRuntime.CompactionWindow(), s.agentMaxTurns("mainagent"))
	main.SetFindingRecorder(s.evidenceStore())
	main.SetCompactionWindowResolver(mainRuntime.CompactionWindow)
	main.SetNonStreaming(mainRuntime.nonStreaming)
	main.SetMaxTokens(mainRuntime.maxTokens)
	main.SetNoaEnabled(s.m.NoaCompactionEnabled) // 实验功能:noa 上下文压缩(平台级开关,每 run 读)
	main.SetProxy(s.m.ProxyAddr(), s.m.ProxyCACert())
	main.SetProxyProvider(s.m.ProxyAddr)
	main.SetBashProxy(s.m.AgentBashProxyAddr(), s.m.AgentBashCA())
	main.SetWebSearch(s.webSearchFor("mainagent"))
	main.SetSteerWork(s.engine.SteerWork) // steer_work：人对运行中 work 实时纠偏
	bundle := &taskAgentBundle{
		runtime: goalRuntime, plannerRuntime: plannerRuntime, workerRuntime: workerRuntime,
		mainRuntime: mainRuntime, pl: pl, wk: wk, main: main,
		pinnedWorkers:      map[int64]*agent.Worker{},
		phaseWorkers:       map[string]*agent.Worker{},
		pinnedPhaseWorkers: map[int64]map[string]*agent.Worker{},
	}
	s.taskAgents[t.ID] = bundle
	return bundle
}

func (s *Server) workerForTaskSlot(t *Task, slot WorkerSlot) (*agent.Worker, error) {
	return s.workerForPhaseSlot(t, slot, "")
}

// workerForPhaseSlot returns the pinned worker for (profile, phase). Empty phase
// means the generic worker. Caching keeps one worker (and its transcript store)
// per phase/profile for the task's lifetime.
func (s *Server) workerForPhaseSlot(t *Task, slot WorkerSlot, phase string) (*agent.Worker, error) {
	if slot.ProfileID <= 0 {
		return nil, errors.New("worker slot is not pinned")
	}
	_, cfg, ok := s.providerForProfile(slot.ProfileID)
	if !ok {
		return nil, fmt.Errorf("LLM profile #%d is missing or invalid", slot.ProfileID)
	}
	bundle := s.agentsForTask(t)
	s.taskAgentMu.Lock()
	defer s.taskAgentMu.Unlock()
	if current := s.taskAgents[t.ID]; current != nil {
		bundle = current
	}
	id := slot.ProfileID
	if phase == "" || phase == "worker" {
		if bundle.pinnedWorkers == nil {
			bundle.pinnedWorkers = make(map[int64]*agent.Worker)
		}
		if worker := bundle.pinnedWorkers[id]; worker != nil {
			return worker, nil
		}
		runtime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: "worker", pinProfileID: &id}
		worker := s.buildTaskWorker(t, runtime, cfg.Model, "worker")
		bundle.pinnedWorkers[id] = worker
		return worker, nil
	}
	if bundle.pinnedPhaseWorkers == nil {
		bundle.pinnedPhaseWorkers = make(map[int64]map[string]*agent.Worker)
	}
	byPhase := bundle.pinnedPhaseWorkers[id]
	if byPhase == nil {
		byPhase = make(map[string]*agent.Worker)
		bundle.pinnedPhaseWorkers[id] = byPhase
	}
	if worker := byPhase[phase]; worker != nil {
		return worker, nil
	}
	runtime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: phase, pinProfileID: &id}
	worker := s.buildTaskWorker(t, runtime, cfg.Model, phase)
	byPhase[phase] = worker
	return worker, nil
}

// workerForTaskIntent resolves the phase worker for an already-claimed intent.
// Empty phase returns (nil, nil) so the engine uses its generic fallback.
func (s *Server) workerForTaskIntent(t *Task, slot WorkerSlot, intent *db.Node) (*agent.Worker, error) {
	phase := phaseOfIntent(intent)
	if phase == "" {
		return nil, nil
	}
	if s.m != nil && s.m.pg != nil {
		a, err := s.m.pg.GetAgentByKey(phase)
		if err != nil {
			return nil, err
		}
		if a == nil || !a.Enabled {
			return nil, fmt.Errorf("阶段 agent %s 未启用", phase)
		}
	}
	if slot.ProfileID > 0 {
		return s.workerForPhaseSlot(t, slot, phase)
	}
	bundle := s.agentsForTask(t)
	s.taskAgentMu.Lock()
	defer s.taskAgentMu.Unlock()
	if current := s.taskAgents[t.ID]; current != nil {
		bundle = current
	}
	if bundle.phaseWorkers == nil {
		bundle.phaseWorkers = make(map[string]*agent.Worker)
	}
	if worker := bundle.phaseWorkers[phase]; worker != nil {
		return worker, nil
	}
	runtime := &taskLLMRuntime{s: s, taskID: t.ID, agentKey: phase}
	worker := s.buildTaskWorker(t, runtime, "task-router", phase)
	bundle.phaseWorkers[phase] = worker
	return worker, nil
}

func (s *Server) syncTaskLLMState(pt *db.Task) {
	if pt == nil {
		return
	}
	id := fmt.Sprintf("%d", pt.ID)
	s.m.mu.Lock()
	if task := s.m.tasks[id]; task != nil {
		task.setLLMState(pt.LLMProfileID, pt.ActiveLLMProfileID, pt.LLMProfileIDs, pt.LLMChainRevision, pt.LLMFailoverState, pt.LLMFailoverReason)
	}
	s.m.mu.Unlock()
}

func (s *Server) emitTaskLLMTransition(t *Task, transition db.TaskLLMTransition, cause error) {
	if t == nil {
		return
	}
	previous := s.llmAuditProfile(transition.PreviousProfileID)
	var next *llmAuditProfile
	if transition.NextProfileID != nil {
		next = s.llmAuditProfile(*transition.NextProfileID)
	}
	mode := "automatic"
	kind := "llm_switch"
	summary := fmt.Sprintf("%s 额度不足", llmAuditProfileLabel(previous))
	if transition.NextProfileID != nil {
		summary += fmt.Sprintf("，后续调用切换到 %s", llmAuditProfileLabel(next))
	} else {
		mode = "exhausted"
		kind = "llm_failover"
		summary += "，配置链已耗尽"
	}
	metadata, _ := json.Marshal(llmActivityMetadata{LLMTransition: llmTransitionAudit{
		Mode: mode, Reason: cause.Error(), Previous: previous, Next: next,
	}})
	s.engine.emitActivity(t, db.Activity{Worker: "system", Kind: kind, IsError: transition.ChainExhausted, Summary: summary, Detail: cause.Error(), Metadata: metadata})
	log.Printf("[llm-failover] task %s: %s", t.ID, summary)
}

func (s *Server) llmAuditProfile(id int64) *llmAuditProfile {
	if id <= 0 || s.m == nil || s.m.pg == nil {
		return nil
	}
	p, err := s.m.pg.ProfileByID(id)
	if err != nil || p == nil {
		return &llmAuditProfile{ID: id, Name: fmt.Sprintf("配置 #%d", id)}
	}
	return &llmAuditProfile{ID: p.ID, Name: p.Name, Format: p.Format, Model: p.Model}
}

func llmAuditProfileLabel(profile *llmAuditProfile) string {
	if profile == nil {
		return "默认配置"
	}
	name := profile.Name
	if name == "" {
		name = fmt.Sprintf("配置 #%d", profile.ID)
	}
	detail := []string{}
	if profile.Format != "" {
		detail = append(detail, profile.Format)
	}
	if profile.Model != "" {
		detail = append(detail, profile.Model)
	}
	if len(detail) == 0 {
		return name
	}
	return fmt.Sprintf("%s（%s）", name, strings.Join(detail, " / "))
}

func sameOptionalID(a, b *int64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func (s *Server) emitManualTaskLLMSwitch(t *Task, previousID, nextID *int64) db.Activity {
	previous := (*llmAuditProfile)(nil)
	next := (*llmAuditProfile)(nil)
	if previousID != nil {
		previous = s.llmAuditProfile(*previousID)
	}
	if nextID != nil {
		next = s.llmAuditProfile(*nextID)
	}
	summary := fmt.Sprintf("用户手动将任务 LLM 从 %s 切换到 %s", llmAuditProfileLabel(previous), llmAuditProfileLabel(next))
	metadata, _ := json.Marshal(llmActivityMetadata{LLMTransition: llmTransitionAudit{
		Mode: "manual", Reason: "用户手动切换任务 LLM", Previous: previous, Next: next,
	}})
	return s.engine.emitActivity(t, db.Activity{Worker: "system", Kind: "llm_switch", Summary: summary, Detail: summary, Metadata: metadata})
}
