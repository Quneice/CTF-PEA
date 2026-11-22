// stores/useApprovalsStore.ts — 审批域(待审批决策/历史/任务域/详情/执行回放)。
// server 契约(server/intercept.go + server/server.go 路由):
// - GET  /api/intercept/pending                          → {pending:[InterceptPending]}
// - POST /api/intercept/pending/{id}/decide              body {decision:"allowed"|"denied"} → {ok:true}
//        409 = 已被处理(重复决策/超时先到);决策不携带理由(server 无 reason 字段)
// - GET  /api/intercept/history?page=&size=&status=&decision_source=&q=&from=&to=
//        → {items:[InterceptApprovalRow],total,page,page_size};无任何参数时走 {items,total} 分支
// - GET  /api/intercept/task/{taskID}?同上               → 同上(任务域)
// - GET  /api/intercept/history/{id}                     → InterceptApprovalRow + audit(审查快照)
// - GET  /api/intercept/history/{id}/execution?conversation=
//        → {conversation_id,task_id,session,seq,items:[ActivityDTO]}(原始调用+配对结果,消息序列)
// 筛选参数名以 server interceptFilterParams 为准:status/decision_source/q/from/to(YYYY-MM-DD)。
// snake_case → camelCase 一律在本 store mapXxx 完成,组件只消费 camelCase。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type {
  Activity,
  InterceptAudit,
  InterceptContextEntry,
  InterceptDetail,
  InterceptExecution,
  InterceptHistory,
  InterceptPending,
} from "../lib/types";

export type ApprovalDecision = "allowed" | "denied";

/** 历史/任务域筛选(status/decisionSource/q/from/to,与 server interceptFilterParams 对齐)。 */
export interface ApprovalFilter {
  status?: InterceptPending["status"];
  decisionSource?: "rule" | "model" | "manual" | "unknown";
  q?: string;
  from?: string;
  to?: string;
}

const PAGE_SIZE = 20;

// ---- snake_case 原始形状(仅 store 内部使用) ----

interface RawPending {
  id?: number;
  rule_id?: number | null;
  conversation_id?: number | null;
  task_id?: string | null;
  agent_name?: string;
  tool_name?: string;
  tool_input?: unknown;
  status?: InterceptPending["status"];
  decision_source?: InterceptPending["decisionSource"];
  reason?: string;
  decided_at?: string | null;
  created_at?: string;
}

interface RawHistory extends RawPending {
  conv_title?: string;
  conv_agent_key?: string;
  rule_name?: string;
}

interface RawContextEntry {
  kind?: string;
  tool?: string;
  tool_use_id?: string;
  text?: string;
  is_error?: boolean;
  truncated?: boolean;
}

interface RawAudit extends Record<string, unknown> {
  run_id?: string;
  tool_use_id?: string;
  correlation?: InterceptAudit["correlation"];
  input_digest?: string;
  user_message?: string;
  user_truncated?: boolean;
  context?: RawContextEntry[] | null;
  context_truncated?: boolean;
  captured_at?: string;
  model_fallback?: boolean;
  model_input_digest?: string;
  initial_action?: InterceptAudit["initialAction"];
  initial_reason?: string;
  effective_action?: InterceptAudit["effectiveAction"];
  decision_reason?: string;
  rule_name?: string;
  config_digest?: string;
  profile_id?: number;
  execution_status?: InterceptAudit["executionStatus"];
  output?: string;
  output_truncated?: boolean;
  execution_ended_at?: string;
}

interface RawActivity {
  seq?: number;
  intent_id?: string;
  worker?: string;
  ts?: string;
  kind?: Activity["kind"];
  tool?: string;
  tool_use_id?: string;
  is_error?: boolean;
  summary?: string;
  detail?: string;
  metadata?: Record<string, unknown>;
  source_task_id?: string;
  inherited?: boolean;
  main_seg?: number;
}

// ---- 映射(server 一律 snake_case) ----

function mapPending(r: RawPending): InterceptPending {
  return {
    id: r.id ?? 0,
    ruleId: r.rule_id ?? undefined,
    conversationId: r.conversation_id ?? undefined,
    taskId: r.task_id ?? undefined,
    agentName: r.agent_name ?? "",
    toolName: r.tool_name ?? "",
    toolInput:
      r.tool_input && typeof r.tool_input === "object" && !Array.isArray(r.tool_input)
        ? (r.tool_input as Record<string, unknown>)
        : {},
    status: r.status ?? "pending",
    decisionSource: r.decision_source ?? "",
    reason: r.reason ?? "",
    decidedAt: r.decided_at ?? undefined,
    createdAt: r.created_at ?? "",
  };
}

function mapHistory(r: RawHistory): InterceptHistory {
  return {
    ...mapPending(r),
    convTitle: r.conv_title ?? "",
    convAgentKey: r.conv_agent_key ?? "",
    ruleName: r.rule_name ?? "",
  };
}

function mapContextEntry(c: RawContextEntry): InterceptContextEntry {
  return {
    kind: c.kind ?? "",
    tool: c.tool || undefined,
    toolUseId: c.tool_use_id || undefined,
    text: c.text ?? "",
    isError: c.is_error === true,
    truncated: c.truncated === true,
  };
}

function mapAudit(a: RawAudit): InterceptAudit {
  return {
    runId: a.run_id || undefined,
    toolUseId: a.tool_use_id || undefined,
    correlation: a.correlation ?? "unavailable",
    inputDigest: a.input_digest ?? "",
    userMessage: a.user_message ?? "",
    userTruncated: a.user_truncated || undefined,
    context: Array.isArray(a.context) ? a.context.map(mapContextEntry) : null,
    contextTruncated: a.context_truncated || undefined,
    capturedAt: a.captured_at ?? "",
    modelFallback: a.model_fallback || undefined,
    modelInput:
      a.model_input && typeof a.model_input === "object" && !Array.isArray(a.model_input)
        ? (a.model_input as Record<string, unknown>)
        : undefined,
    modelInputDigest: a.model_input_digest || undefined,
    initialAction: a.initial_action ?? "ask",
    initialReason: a.initial_reason ?? "",
    effectiveAction: a.effective_action || undefined,
    decisionReason: a.decision_reason || undefined,
    ruleName: a.rule_name || undefined,
    configDigest: a.config_digest || undefined,
    profileId: a.profile_id || undefined,
    executionStatus: a.execution_status ?? "unknown",
    output: a.output || undefined,
    outputTruncated: a.output_truncated || undefined,
    executionEndedAt: a.execution_ended_at || undefined,
  };
}

function mapDetail(r: RawHistory & { audit?: RawAudit | null }): InterceptDetail {
  return { ...mapHistory(r), audit: r.audit ? mapAudit(r.audit) : null };
}

function mapActivity(a: RawActivity): Activity {
  return {
    seq: a.seq ?? 0,
    intentId: a.intent_id || undefined,
    worker: a.worker ?? "",
    ts: a.ts ?? "",
    kind: a.kind ?? "text",
    tool: a.tool || undefined,
    toolUseId: a.tool_use_id || undefined,
    isError: a.is_error === true,
    summary: a.summary ?? "",
    detail: a.detail || undefined,
    metadata: a.metadata,
    sourceTaskId: a.source_task_id || undefined,
    inherited: a.inherited || undefined,
    mainSeg: a.main_seg,
  };
}

/** 历史列表查询串(page/size 恒带;筛选仅在有值时拼,保持 URL 干净)。 */
function listQuery(page: number, size: number, filter: ApprovalFilter): string {
  const parts = [`page=${page}`, `size=${size}`];
  if (filter.status) parts.push(`status=${encodeURIComponent(filter.status)}`);
  if (filter.decisionSource) parts.push(`decision_source=${encodeURIComponent(filter.decisionSource)}`);
  const q = filter.q?.trim();
  if (q) parts.push(`q=${encodeURIComponent(q)}`);
  if (filter.from) parts.push(`from=${encodeURIComponent(filter.from)}`);
  if (filter.to) parts.push(`to=${encodeURIComponent(filter.to)}`);
  return parts.join("&");
}

interface ApprovalsState {
  // ---- 待审批(独立队列,不受历史筛选影响;上游语义) ----
  pending: InterceptPending[];
  pendingLoading: boolean;
  pendingError: string | null;
  // ---- 历史 / 任务域(共用一套列表状态,scopeTaskId 决定端点) ----
  scopeTaskId: string | null; // null → 全局历史;有值 → 任务域
  items: InterceptHistory[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  error: string | null;
  filter: ApprovalFilter;
  // ---- 详情 / 执行回放 ----
  detail: InterceptDetail | null;
  detailId: number | null;
  detailLoading: boolean;
  detailError: string | null;
  execution: InterceptExecution | null;
  executionId: number | null;
  executionLoading: boolean;
  executionError: string | null;
  // ---- 决策 ----
  decidingId: number | null;
  decideError: string | null;

  loadPending: () => Promise<void>;
  /** 按当前 scope/filter/page 拉列表;silent=true 静默刷新(保留旧数据,决策后对齐用) */
  loadList: (opts?: { silent?: boolean }) => Promise<void>;
  /** 合并筛选并回第 1 页重拉 */
  setFilter: (patch: ApprovalFilter) => Promise<void>;
  /** 翻页重拉 */
  setPage: (page: number) => Promise<void>;
  /** 任务域切换( taskId=null → 全局历史),回第 1 页重拉 */
  setScope: (taskId: string | null) => Promise<void>;
  openDetail: (id: number) => Promise<void>;
  /** 执行回放;conversationId 为审批关联会话(server 用于精确定位已删会话场景) */
  loadExecution: (id: number, conversationId?: number | null) => Promise<void>;
  /** 审批决策;成功 true(乐观更新 + 静默重拉),失败 false */
  decide: (id: number, decision: ApprovalDecision) => Promise<boolean>;
  reset: () => void;
}

const INITIAL = {
  pending: [] as InterceptPending[],
  pendingLoading: false,
  pendingError: null as string | null,
  scopeTaskId: null as string | null,
  items: [] as InterceptHistory[],
  total: 0,
  page: 1,
  pageSize: PAGE_SIZE,
  loading: false,
  error: null as string | null,
  filter: {} as ApprovalFilter,
  detail: null as InterceptDetail | null,
  detailId: null as number | null,
  detailLoading: false,
  detailError: null as string | null,
  execution: null as InterceptExecution | null,
  executionId: null as number | null,
  executionLoading: false,
  executionError: null as string | null,
  decidingId: null as number | null,
  decideError: null as string | null,
};

export const useApprovalsStore = create<ApprovalsState>()((set, get) => {
  // 列表请求序号:筛选/翻页/决策后的旧响应不得覆盖新状态
  let requestSeq = 0;

  const messageOf = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);

  const fetchList = async (taskId: string | null, page: number, filter: ApprovalFilter, silent: boolean) => {
    const id = ++requestSeq;
    set(silent ? {} : { loading: true, error: null });
    try {
      const r = await api<{ items?: RawHistory[]; total?: number }>(
        taskId === null
          ? `/api/intercept/history?${listQuery(page, PAGE_SIZE, filter)}`
          : `/api/intercept/task/${encodeURIComponent(taskId)}?${listQuery(page, PAGE_SIZE, filter)}`,
      );
      if (id !== requestSeq) return;
      set({
        items: (r.items ?? []).map(mapHistory),
        total: r.total ?? r.items?.length ?? 0,
        page,
        loading: false,
        error: null,
      });
    } catch (e) {
      if (id !== requestSeq) return;
      if (!silent) set({ loading: false, error: messageOf(e, "审批记录加载失败") });
    }
  };

  return {
    ...INITIAL,

    loadPending: async () => {
      set({ pendingLoading: true, pendingError: null });
      try {
        const r = await api<{ pending?: RawPending[] }>("/api/intercept/pending");
        set({ pending: (r.pending ?? []).map(mapPending), pendingLoading: false });
      } catch (e) {
        set({ pendingLoading: false, pendingError: messageOf(e, "待审批列表加载失败") });
      }
    },

    loadList: async (opts) => {
      const { scopeTaskId, page, filter } = get();
      await fetchList(scopeTaskId, page, filter, opts?.silent ?? false);
    },

    setFilter: async (patch) => {
      set({ filter: { ...get().filter, ...patch }, page: 1 });
      await fetchList(get().scopeTaskId, 1, get().filter, false);
    },

    setPage: async (page) => {
      set({ page });
      await fetchList(get().scopeTaskId, page, get().filter, false);
    },

    setScope: async (taskId) => {
      if (get().scopeTaskId === taskId) return; // 同域重复设置(重挂载/严格模式)不重拉
      set({ scopeTaskId: taskId, page: 1, items: [], total: 0 });
      await fetchList(taskId, 1, get().filter, false);
    },

    openDetail: async (id) => {
      set({ detailId: id, detail: null, detailLoading: true, detailError: null });
      try {
        const r = await api<RawHistory & { audit?: RawAudit | null }>(`/api/intercept/history/${id}`);
        set({ detail: mapDetail(r), detailLoading: false });
      } catch (e) {
        set({ detailLoading: false, detailError: messageOf(e, "审批详情加载失败") });
      }
    },

    loadExecution: async (id, conversationId) => {
      set({ executionId: id, execution: null, executionLoading: true, executionError: null });
      try {
        const query = conversationId ? `?conversation=${conversationId}` : "";
        const r = await api<{
          conversation_id?: number | null;
          task_id?: string | null;
          session?: string;
          seq?: number;
          items?: RawActivity[];
        }>(`/api/intercept/history/${id}/execution${query}`);
        set({
          execution: {
            conversationId: r.conversation_id ?? null,
            taskId: r.task_id ?? null,
            session: r.session ?? "",
            seq: r.seq ?? 0,
            items: (r.items ?? []).map(mapActivity),
          },
          executionLoading: false,
        });
      } catch (e) {
        set({ executionLoading: false, executionError: messageOf(e, "执行回放加载失败") });
      }
    },

    decide: async (id, decision) => {
      if (get().decidingId != null) return false;
      set({ decidingId: id, decideError: null });
      try {
        await api<{ ok?: boolean }>(`/api/intercept/pending/${id}/decide`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        // 乐观更新:待审批移除、列表行状态就地更新(对齐上游);随后静默重拉对齐 server 真相
        set((s) => ({
          pending: s.pending.filter((p) => p.id !== id),
          items: s.items.map((it) =>
            it.id === id ? { ...it, status: decision, decidedAt: new Date().toISOString() } : it,
          ),
        }));
        void get().loadPending();
        await get().loadList({ silent: true });
        set({ decidingId: null });
        return true;
      } catch (e) {
        set({ decidingId: null, decideError: messageOf(e, "审批决策失败") });
        void get().loadPending();
        return false;
      }
    },

    reset: () => {
      requestSeq++;
      set({ ...INITIAL });
    },
  };
});
