// stores/useTaskOverviewStore.ts — 总览 tab 数据面(目标/约束/范围 CRUD + 意图重跑 + token 按模型)。
// 契约(server/server.go + goals_api.go + constraints_api.go + task_llm,已 grep 核实):
// - 目标:GET/POST /api/tasks/{id}/goals、PATCH/DELETE /api/tasks/{id}/goals/{gid}
//   body {text, vulnclass?};新增/修改 server 会唤醒 planner 并复活任务,删除不复活
// - 约束:GET/POST /api/tasks/{id}/constraints、PATCH/DELETE /api/tasks/{id}/constraints/{cid}
//   body {text, kind: allow|deny}(server normalizeConstraintKind 校验)
// - 范围:GET/POST /api/tasks/{id}/scope(body {kind, value, reason?})、
//   DELETE /api/tasks/{id}/scope/{sid};server 无批量端点,批量导入 = 逐条 POST
//   (kind 取值 company|root_domain|subdomain|ip|cidr|icp|keyword;
//    lib/companyScope 的 domain 归类映射为 root_domain,ip/cidr/icp/keyword 原样)
// - 意图:GET /api/exploration/intents?task=&limit=300;重跑单条
//   POST /api/tasks/{id}/intents/{iid}/rerun(仅 blocked/exhausted/stopped 可重跑)、
//   批量重跑全部 blocked POST /api/tasks/{id}/intents/rerun-blocked → {reopened}
//   (与 sessions tab 的 /intents/{iid}/control 是两个端点,勿混用)
// - token 按模型:GET /api/llm/records/by-model?task= → {models: ModelTokenStat[]}(常开计量账本)
// - LLM 解析:GET /api/tasks/{id}/llm/resolution → {mainagent|planner|worker: taskLLMResolution}
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { parseScopeText, type ScopeRule } from "../lib/companyScope";

export interface OverviewGoal {
  id: string;
  text: string;
  vulnclass: string;
  state: string;
  origin: string;
  ts: string;
}

export interface OverviewConstraint {
  id: string;
  kind: string; // allow | deny
  text: string;
  origin: string;
  ts: string;
}

/** 任务范围一行(server TaskScope;kind=company 时 companyName 已解析)。 */
export interface OverviewScopeRow {
  id: string;
  taskId: string;
  kind: string; // company | root_domain | subdomain | ip | cidr | icp | keyword
  value: string;
  domain: string;
  net: string;
  companyName: string;
  source: string; // auto | agent | manual
  reason: string;
}

export interface OverviewIntent {
  id: string;
  payload: string;
  state: string;
  origin: string;
  ts: string;
  inherited: boolean;
}

/** 按模型聚合的 token 用量(server db.ModelTokenStat 的 camel 映射)。 */
export interface ModelTokenStat {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** 单角色 LLM 解析结果(server taskLLMResolution)。 */
export interface LlmRoleResolution {
  profileId?: number;
  name: string;
  format: string;
  model: string;
  source: string; // agent_binding | task_chain | global_profile | environment | global
  available: boolean;
  reason: string;
}

/** 批量导入范围的结果:added=成功条数,failed=逐行错误(value: message)。 */
export interface ScopeImportResult {
  added: number;
  failed: string[];
}

interface RawGoal {
  id?: number | string;
  text?: string;
  vulnclass?: string;
  state?: string;
  origin?: string;
  ts?: string;
}

interface RawConstraint {
  id?: number | string;
  kind?: string;
  text?: string;
  origin?: string;
  ts?: string;
}

interface RawScopeRow {
  id?: number | string;
  task_id?: number | string;
  kind?: string;
  value?: string;
  domain?: string;
  net?: string;
  company_name?: string;
  source?: string;
  reason?: string;
}

interface RawIntent {
  id?: number | string;
  payload?: string;
  state?: string;
  origin?: string;
  ts?: string;
  inherited?: boolean;
}

interface RawModelStat {
  model?: string;
  calls?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
}

interface RawResolution {
  profile_id?: number;
  name?: string;
  format?: string;
  model?: string;
  source?: string;
  available?: boolean;
  reason?: string;
}

function mapGoal(g: RawGoal): OverviewGoal {
  return {
    id: String(g.id ?? ""),
    text: g.text ?? "",
    vulnclass: g.vulnclass ?? "",
    state: g.state ?? "open",
    origin: g.origin ?? "",
    ts: g.ts ?? "",
  };
}

function mapConstraint(c: RawConstraint): OverviewConstraint {
  return {
    id: String(c.id ?? ""),
    kind: c.kind === "allow" ? "allow" : "deny",
    text: c.text ?? "",
    origin: c.origin ?? "",
    ts: c.ts ?? "",
  };
}

function mapScopeRow(r: RawScopeRow): OverviewScopeRow {
  return {
    id: String(r.id ?? ""),
    taskId: String(r.task_id ?? ""),
    kind: r.kind ?? "",
    value: r.value ?? "",
    domain: r.domain ?? "",
    net: r.net ?? "",
    companyName: r.company_name ?? "",
    source: r.source ?? "manual",
    reason: r.reason ?? "",
  };
}

function mapIntent(n: RawIntent): OverviewIntent {
  return {
    id: String(n.id ?? ""),
    payload: n.payload ?? "",
    state: n.state ?? "",
    origin: n.origin ?? "",
    ts: n.ts ?? "",
    inherited: n.inherited === true,
  };
}

function mapModelStat(m: RawModelStat): ModelTokenStat {
  return {
    model: m.model ?? "(unknown)",
    calls: m.calls ?? 0,
    inputTokens: m.input_tokens ?? 0,
    outputTokens: m.output_tokens ?? 0,
    cacheReadTokens: m.cache_read_tokens ?? 0,
    cacheWriteTokens: m.cache_write_tokens ?? 0,
  };
}

function mapResolution(r: RawResolution): LlmRoleResolution {
  return {
    profileId: typeof r.profile_id === "number" ? r.profile_id : undefined,
    name: r.name ?? "",
    format: r.format ?? "",
    model: r.model ?? "",
    source: r.source ?? "",
    available: r.available === true,
    reason: r.reason ?? "",
  };
}

/** 响应兼容:server 正常给 {goals:[...]} 包裹形态;退化成裸数组(测试桩)也接。 */
function rowsOf<T>(resp: unknown, key: string, map: (raw: unknown) => T): T[] {
  const arr = Array.isArray(resp)
    ? resp
    : resp != null && typeof resp === "object" && Array.isArray((resp as Record<string, unknown>)[key])
      ? ((resp as Record<string, unknown>)[key] as unknown[])
      : [];
  return arr.map((raw) => map(raw));
}

/**
 * companyScope 归类 → 任务范围 kind。lib 只产 domain|ip|cidr|icp|keyword,
 * server task_scope 认 company|root_domain|subdomain|ip|cidr|icp|keyword;
 * 文本行没有「子域」粒度,bare 域名(含 URL)统一落 root_domain(server 会取根域)。
 */
function taskScopeKind(rule: ScopeRule): string {
  switch (rule.kind) {
    case "domain":
      return "root_domain";
    default:
      return rule.kind;
  }
}

/** 可重跑的意图状态(server ReopenIntent 白名单)。 */
export function isRerunnable(state: string): boolean {
  return state === "blocked" || state === "exhausted" || state === "stopped";
}

interface TaskOverviewState {
  taskId: string | null;
  goals: OverviewGoal[];
  constraints: OverviewConstraint[];
  scope: OverviewScopeRow[];
  intents: OverviewIntent[];
  tokenByModel: ModelTokenStat[];
  llmResolution: Record<string, LlmRoleResolution>;
  loading: boolean;
  /** 加载之外的错误(重跑失败等;加载降级不置错) */
  error: string | null;
  goalsBusy: boolean;
  goalsError: string | null;
  constraintsBusy: boolean;
  constraintsError: string | null;
  scopeBusy: boolean;
  scopeError: string | null;
  /** 批量导入进行中(逐条 POST 可能较慢) */
  importing: boolean;
  /** 正在重跑的意图 id;批量用 "__all__" */
  rerunningId: string | null;
  /** 进入任务:并行装配六路数据;单路失败降级为空态不阻塞整页 */
  open: (taskId: string) => Promise<void>;
  /** 以当前 taskId 重拉全量(轮询/变更后刷新) */
  refresh: () => Promise<void>;
  close: () => void;
  addGoal: (taskId: string, text: string, vulnclass?: string) => Promise<boolean>;
  updateGoal: (taskId: string, gid: string, text: string, vulnclass?: string) => Promise<boolean>;
  deleteGoal: (taskId: string, gid: string) => Promise<boolean>;
  addConstraint: (taskId: string, text: string, kind: string) => Promise<boolean>;
  updateConstraint: (taskId: string, cid: string, text: string, kind: string) => Promise<boolean>;
  deleteConstraint: (taskId: string, cid: string) => Promise<boolean>;
  addScope: (taskId: string, kind: string, value: string) => Promise<boolean>;
  deleteScope: (taskId: string, sid: string) => Promise<boolean>;
  /** 范围批量导入:逐行 parseScopeText 归类后逐条 POST(无批量端点);返回 added/failed */
  importScopeText: (taskId: string, text: string) => Promise<ScopeImportResult>;
  /** 重跑单条意图(blocked/exhausted/stopped):成功后本地置 open 并整表刷新 */
  rerunIntent: (taskId: string, intentId: string) => Promise<boolean>;
  /** 批量重跑全部 blocked:返回重开条数,失败 null */
  rerunBlocked: (taskId: string) => Promise<number | null>;
}

export const useTaskOverviewStore = create<TaskOverviewState>()((set, get) => ({
  taskId: null,
  goals: [],
  constraints: [],
  scope: [],
  intents: [],
  tokenByModel: [],
  llmResolution: {},
  loading: false,
  error: null,
  goalsBusy: false,
  goalsError: null,
  constraintsBusy: false,
  constraintsError: null,
  scopeBusy: false,
  scopeError: null,
  importing: false,
  rerunningId: null,

  open: async (taskId) => {
    set({
      taskId,
      goals: [],
      constraints: [],
      scope: [],
      intents: [],
      tokenByModel: [],
      llmResolution: {},
      loading: true,
      error: null,
    });
    await get().refresh();
    set({ loading: false });
  },

  refresh: async () => {
    const taskId = get().taskId;
    if (!taskId) return;
    // 六路并行;goal/constraint 400 级失败会自然落到空态,轮询/操作后刷新兜底
    const [goals, constraints, scope, intents, tokenByModel, resolution] = await Promise.all([
      api<unknown>(`/api/tasks/${taskId}/goals`).catch(() => null),
      api<unknown>(`/api/tasks/${taskId}/constraints`).catch(() => null),
      api<unknown>(`/api/tasks/${taskId}/scope`).catch(() => null),
      api<unknown>(`/api/exploration/intents?task=${taskId}&limit=300`).catch(() => null),
      api<unknown>(`/api/llm/records/by-model?task=${taskId}`).catch(() => null),
      api<unknown>(`/api/tasks/${taskId}/llm/resolution`).catch(() => null),
    ]);
    if (get().taskId !== taskId) return; // 期间已切换/关闭任务
    const resolutionMap: Record<string, LlmRoleResolution> = {};
    if (resolution && typeof resolution === "object" && !Array.isArray(resolution)) {
      for (const [role, raw] of Object.entries(resolution as Record<string, unknown>)) {
        if (raw && typeof raw === "object") resolutionMap[role] = mapResolution(raw as RawResolution);
      }
    }
    set({
      goals: rowsOf(goals, "goals", (raw) => mapGoal(raw as RawGoal)),
      constraints: rowsOf(constraints, "constraints", (raw) => mapConstraint(raw as RawConstraint)),
      scope: rowsOf(scope, "scope", (raw) => mapScopeRow(raw as RawScopeRow)),
      intents: rowsOf(intents, "items", (raw) => mapIntent(raw as RawIntent)),
      tokenByModel: rowsOf(tokenByModel, "models", (raw) => mapModelStat(raw as RawModelStat)),
      llmResolution: resolutionMap,
    });
  },

  close: () =>
    set({
      taskId: null,
      goals: [],
      constraints: [],
      scope: [],
      intents: [],
      tokenByModel: [],
      llmResolution: {},
      loading: false,
      error: null,
      goalsBusy: false,
      goalsError: null,
      constraintsBusy: false,
      constraintsError: null,
      scopeBusy: false,
      scopeError: null,
      importing: false,
      rerunningId: null,
    }),

  addGoal: async (taskId, text, vulnclass) => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    set({ goalsBusy: true, goalsError: null });
    try {
      await api(`/api/tasks/${taskId}/goals`, {
        method: "POST",
        body: JSON.stringify({ text: trimmed, vulnclass: vulnclass?.trim() ?? "" }),
      });
      set({ goalsBusy: false });
      await get().refresh();
      return true;
    } catch (e) {
      set({ goalsBusy: false, goalsError: e instanceof ApiError ? e.message : "新增目标失败" });
      return false;
    }
  },

  updateGoal: async (taskId, gid, text, vulnclass) => {
    const trimmed = text.trim();
    if (!trimmed) return false;
    set({ goalsBusy: true, goalsError: null });
    try {
      await api(`/api/tasks/${taskId}/goals/${encodeURIComponent(gid)}`, {
        method: "PATCH",
        body: JSON.stringify({ text: trimmed, vulnclass: vulnclass?.trim() ?? "" }),
      });
      set({ goalsBusy: false });
      await get().refresh();
      return true;
    } catch (e) {
      set({ goalsBusy: false, goalsError: e instanceof ApiError ? e.message : "修改目标失败" });
      return false;
    }
  },

  deleteGoal: async (taskId, gid) => {
    set({ goalsError: null });
    // 乐观移除(server 硬删除;失败刷新还原)
    const prev = get().goals;
    set({ goals: prev.filter((g) => g.id !== gid) });
    try {
      await api(`/api/tasks/${taskId}/goals/${encodeURIComponent(gid)}`, { method: "DELETE" });
      return true;
    } catch (e) {
      set({ goalsError: e instanceof ApiError ? e.message : "删除目标失败" });
      await get().refresh();
      return false;
    }
  },

  addConstraint: async (taskId, text, kind) => {
    const trimmed = text.trim();
    const normalized = kind === "allow" ? "allow" : kind === "deny" ? "deny" : "";
    if (!trimmed || !normalized) return false;
    set({ constraintsBusy: true, constraintsError: null });
    try {
      await api(`/api/tasks/${taskId}/constraints`, {
        method: "POST",
        body: JSON.stringify({ text: trimmed, kind: normalized }),
      });
      set({ constraintsBusy: false });
      await get().refresh();
      return true;
    } catch (e) {
      set({ constraintsBusy: false, constraintsError: e instanceof ApiError ? e.message : "新增约束失败" });
      return false;
    }
  },

  updateConstraint: async (taskId, cid, text, kind) => {
    const trimmed = text.trim();
    const normalized = kind === "allow" ? "allow" : kind === "deny" ? "deny" : "";
    if (!trimmed || !normalized) return false;
    set({ constraintsBusy: true, constraintsError: null });
    try {
      await api(`/api/tasks/${taskId}/constraints/${encodeURIComponent(cid)}`, {
        method: "PATCH",
        body: JSON.stringify({ text: trimmed, kind: normalized }),
      });
      set({ constraintsBusy: false });
      await get().refresh();
      return true;
    } catch (e) {
      set({ constraintsBusy: false, constraintsError: e instanceof ApiError ? e.message : "修改约束失败" });
      return false;
    }
  },

  deleteConstraint: async (taskId, cid) => {
    set({ constraintsError: null });
    const prev = get().constraints;
    set({ constraints: prev.filter((c) => c.id !== cid) });
    try {
      await api(`/api/tasks/${taskId}/constraints/${encodeURIComponent(cid)}`, { method: "DELETE" });
      return true;
    } catch (e) {
      set({ constraintsError: e instanceof ApiError ? e.message : "删除约束失败" });
      await get().refresh();
      return false;
    }
  },

  addScope: async (taskId, kind, value) => {
    const trimmed = value.trim();
    if (!trimmed || !kind) return false;
    set({ scopeBusy: true, scopeError: null });
    try {
      await api(`/api/tasks/${taskId}/scope`, {
        method: "POST",
        body: JSON.stringify({ kind, value: trimmed }),
      });
      set({ scopeBusy: false });
      await get().refresh();
      return true;
    } catch (e) {
      set({ scopeBusy: false, scopeError: e instanceof ApiError ? e.message : "新增范围失败" });
      return false;
    }
  },

  deleteScope: async (taskId, sid) => {
    set({ scopeError: null });
    const prev = get().scope;
    set({ scope: prev.filter((r) => r.id !== sid) });
    try {
      await api(`/api/tasks/${taskId}/scope/${encodeURIComponent(sid)}`, { method: "DELETE" });
      return true;
    } catch (e) {
      set({ scopeError: e instanceof ApiError ? e.message : "删除范围失败" });
      await get().refresh();
      return false;
    }
  },

  importScopeText: async (taskId, text) => {
    const rules = parseScopeText(text);
    if (rules.length === 0) return { added: 0, failed: [] };
    set({ importing: true, scopeError: null });
    const failed: string[] = [];
    let added = 0;
    for (const rule of rules) {
      // server 无批量端点:逐条 POST;单条失败不中断,继续导完再汇总
      try {
        await api(`/api/tasks/${taskId}/scope`, {
          method: "POST",
          body: JSON.stringify({ kind: taskScopeKind(rule), value: rule.value }),
        });
        added++;
      } catch (e) {
        failed.push(`${rule.value}: ${e instanceof ApiError ? e.message : "写入失败"}`);
      }
    }
    set({ importing: false });
    await get().refresh();
    return { added, failed };
  },

  rerunIntent: async (taskId, intentId) => {
    if (get().rerunningId) return false;
    set({ rerunningId: intentId, error: null });
    try {
      await api(`/api/tasks/${taskId}/intents/${encodeURIComponent(intentId)}/rerun`, { method: "POST" });
      // 本地立即补状态(worker 重新认领),随后整表刷新以 server 为准
      set({
        rerunningId: null,
        intents: get().intents.map((n) => (n.id === intentId ? { ...n, state: "open" } : n)),
      });
      await get().refresh();
      return true;
    } catch (e) {
      set({
        rerunningId: null,
        error: e instanceof ApiError ? e.message : "重跑失败",
      });
      return false;
    }
  },

  rerunBlocked: async (taskId) => {
    if (get().rerunningId) return null;
    set({ rerunningId: "__all__", error: null });
    try {
      const r = await api<{ reopened?: number }>(`/api/tasks/${taskId}/intents/rerun-blocked`, { method: "POST" });
      const n = typeof r.reopened === "number" ? r.reopened : 0;
      set({
        rerunningId: null,
        intents: get().intents.map((node) => (node.state === "blocked" ? { ...node, state: "open" } : node)),
      });
      await get().refresh();
      return n;
    } catch (e) {
      set({ rerunningId: null, error: e instanceof ApiError ? e.message : "批量重跑失败" });
      return null;
    }
  },
}));
