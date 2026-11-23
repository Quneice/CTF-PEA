// stores/useLlmSettingsStore.ts — LLM 配置域(profile CRUD + 直连供应商 + 模型池 + 重试策略)。
// Phase 1 基座:profile 管理(Task 24 吸收升级在其上增量扩展,不动既有语义)。
// GET  /api/llm/profiles → {profiles: LLMProfileDTO[]}(id 为字符串,api_key 永不下发,
//                            以 api_key_hint 呈现尾缀;priority/pool_exclude = 轮询链顺位)
// POST /api/llm/profiles → 新建/更新(api_key 留空 = 保留已存 key)
// POST /api/llm/profiles/active {id} / DELETE /api/llm/profiles/{id}
// POST /api/llm/test → 连通性测试
// Task 24 增量(端点形状逐一 grep 核实,见 components/llm/ 各卡):
// GET/POST /api/llm(全局直连供应商;setLLM 成功返回 getLLM 同形 payload)
// POST /api/llm/test(同 profile test 的 200 {ok} 契约)/ POST /api/llm/models(拉模型列表)
// GET /api/llm/pool + POST /api/llm/pool/reset{id}(池状态/熔断恢复;开关走 PUT /api/settings)
// GET/POST /api/llm/retry-policy(五层 RetryRule)
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface LlmProfile {
  id: string;
  name: string;
  format: string;
  baseUrl: string;
  model: string;
  apiKeyHint: string;
  streaming: boolean;
  isDefault: boolean;
  /** 轮询链顺位(越大越先用;激活配置恒在链首) */
  priority: number;
  /** true = 不作为故障转移目标 */
  poolExclude: boolean;
}

interface RawProfile {
  id?: string;
  name?: string;
  format?: string;
  base_url?: string;
  model?: string;
  api_key_hint?: string;
  streaming?: boolean;
  is_default?: boolean;
  priority?: number;
  pool_exclude?: boolean;
}

export interface SaveProfileInput {
  id?: string;
  name: string;
  format: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  /** 该 profile 是否已存有 key(编辑时可留空 apiKey) */
  hasStoredKey?: boolean;
  streaming?: boolean;
  ratePerSecond?: number;
  /** 轮询链顺位;缺省不动服务端已存值 */
  priority?: number;
  /** true = 排除出故障转移链 */
  poolExclude?: boolean;
}

// ---- 直连全局供应商(GET/POST /api/llm,server/server.go getLLM/setLLM)----

export interface DirectConfig {
  configured: boolean;
  provider: string;
  model: string;
  baseUrl: string;
  proxy: string;
  /** key 永不下发,只回是否已设置 */
  keySet: boolean;
  ratePerSecond: number;
  ratePerMinute: number;
  contextWindowK: number;
  thinkingType: string;
  reasoningEffort: string;
}

export interface DirectInput {
  provider: string;
  model: string;
  baseUrl?: string;
  proxy?: string;
  /** 留空 = 保留已存 key(需 hasStoredKey) */
  apiKey?: string;
  ratePerSecond?: number;
  /** 当前全局配置是否已存有 key(GET /api/llm 的 key_set) */
  hasStoredKey?: boolean;
}

// ---- 模型池(GET /api/llm/pool,server/llmpool.go LLMPoolMemberStatus)----

export interface PoolMember {
  profileId: string;
  name: string;
  model: string;
  format: string;
  priority: number;
  active: boolean;
  excluded: boolean;
  /** ok | degraded(失败未熔断) | tripped(已熔断) */
  state: string;
  fails: number;
  trips: number;
  cooldownSecs: number;
  lastError: string;
  lastAt: string;
}

export interface PoolStatus {
  enabled: boolean;
  bindFallback: boolean;
  chain: PoolMember[];
}

// ---- 重试策略(GET/POST /api/llm/retry-policy,db/llmretry.go LLMRetryPolicy)----

export interface RetryRule {
  /** 0=内置默认 | -1=显式关闭 | >0=该次数 */
  attempts: number;
  /** 0=沿用该层默认(指数退避) | >0=固定毫秒间隔 */
  intervalMs: number;
}

export interface LlmRetryPolicy {
  connect: RetryRule;
  empty: RetryRule;
  stream: RetryRule;
  breaker: RetryRule;
  intent: RetryRule;
}

export interface RetryPolicyInput {
  connect: RetryRule;
  empty: RetryRule;
  stream: RetryRule;
  breaker: RetryRule;
  intent: RetryRule;
}

export interface ModelsResult {
  ok: boolean;
  models: string[];
  error?: string;
}

interface LlmSettingsState {
  profiles: LlmProfile[];
  loading: boolean;
  error: string | null;
  /** 直连全局供应商配置(GET /api/llm);null = 未加载 */
  direct: DirectConfig | null;
  directError: string | null;
  directSaving: boolean;
  /** 模型池状态(GET /api/llm/pool);null = 未加载 */
  pool: PoolStatus | null;
  poolLoading: boolean;
  poolError: string | null;
  /** 全局重试策略(GET /api/llm/retry-policy);null = 未加载 */
  retryPolicy: LlmRetryPolicy | null;
  retryError: string | null;
  retrySaving: boolean;
  load: () => Promise<void>;
  save: (input: SaveProfileInput) => Promise<boolean>;
  activate: (id: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  test: (input: SaveProfileInput) => Promise<boolean>;
  loadDirect: () => Promise<void>;
  saveDirect: (input: DirectInput) => Promise<boolean>;
  testDirect: (input: DirectInput) => Promise<boolean>;
  fetchModels: (input: Omit<DirectInput, "model"> & { model?: string }) => Promise<ModelsResult>;
  loadPool: () => Promise<void>;
  resetPool: (id?: string) => Promise<boolean>;
  loadRetryPolicy: () => Promise<void>;
  saveRetryPolicy: (p: RetryPolicyInput) => Promise<boolean>;
  clearError: () => void;
}

function mapProfile(p: RawProfile): LlmProfile {
  return {
    id: p.id ?? "",
    name: p.name ?? "",
    format: p.format ?? "openai",
    baseUrl: p.base_url ?? "",
    model: p.model ?? "",
    apiKeyHint: p.api_key_hint ?? "",
    streaming: p.streaming ?? true,
    isDefault: p.is_default ?? false,
    priority: p.priority ?? 0,
    poolExclude: p.pool_exclude ?? false,
  };
}

function bodyOf(input: SaveProfileInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: input.name,
    format: input.format,
    model: input.model,
    base_url: input.baseUrl ?? "",
    api_key: input.apiKey ?? "",
  };
  if (input.streaming != null) body.streaming = input.streaming;
  if (input.ratePerSecond != null) body.rate_per_second = input.ratePerSecond;
  if (input.priority != null) body.priority = input.priority;
  if (input.poolExclude != null) body.pool_exclude = input.poolExclude;
  if (input.id != null) body.id = Number(input.id);
  return body;
}

/** GET/POST /api/llm 的载荷(server getLLM/setLLM)→ camelCase。key 只以 keySet 呈现。 */
function mapDirect(raw: Record<string, unknown>): DirectConfig {
  const metric = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    configured: raw.configured === true,
    provider: str(raw.provider),
    model: str(raw.model),
    baseUrl: str(raw.base_url),
    proxy: str(raw.proxy),
    keySet: raw.key_set === true,
    ratePerSecond: metric(raw.rate_per_second),
    ratePerMinute: metric(raw.rate_per_minute),
    contextWindowK: metric(raw.context_window_k),
    thinkingType: str(raw.thinking_type),
    reasoningEffort: str(raw.reasoning_effort),
  };
}

/** POST /api/llm body(setLLM):api_key 留空 = 服务端保留已存 key。 */
function directBodyOf(input: DirectInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    provider: input.provider,
    model: input.model,
    base_url: input.baseUrl ?? "",
    proxy: input.proxy ?? "",
    api_key: input.apiKey ?? "",
  };
  if (input.ratePerSecond != null) body.rate_per_second = input.ratePerSecond;
  return body;
}

function mapPoolMember(m: Record<string, unknown>): PoolMember {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    profileId: str(m.profile_id),
    name: str(m.name),
    model: str(m.model),
    format: str(m.format),
    priority: num(m.priority),
    active: m.active === true,
    excluded: m.excluded === true,
    state: str(m.state) || "ok",
    fails: num(m.fails),
    trips: num(m.trips),
    cooldownSecs: num(m.cooldown_secs),
    lastError: str(m.last_error),
    lastAt: str(m.last_at),
  };
}

function mapPool(raw: Record<string, unknown>): PoolStatus {
  return {
    enabled: raw.enabled === true,
    bindFallback: raw.bind_fallback === true,
    chain: Array.isArray(raw.chain) ? raw.chain.map((m) => mapPoolMember(m as Record<string, unknown>)) : [],
  };
}

function mapRule(raw: Record<string, unknown>): RetryRule {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { attempts: num(raw.attempts), intervalMs: num(raw.interval_ms) };
}

function mapRetryPolicy(raw: Record<string, unknown>): LlmRetryPolicy {
  const obj = (v: unknown): Record<string, unknown> => (v != null && typeof v === "object" ? (v as Record<string, unknown>) : {});
  return {
    connect: mapRule(obj(raw.connect)),
    empty: mapRule(obj(raw.empty)),
    stream: mapRule(obj(raw.stream)),
    breaker: mapRule(obj(raw.breaker)),
    intent: mapRule(obj(raw.intent)),
  };
}

function retryBodyOf(p: RetryPolicyInput): Record<string, unknown> {
  const rule = (r: RetryRule) => ({ attempts: r.attempts, interval_ms: r.intervalMs });
  return {
    connect: rule(p.connect),
    empty: rule(p.empty),
    stream: rule(p.stream),
    breaker: rule(p.breaker),
    intent: rule(p.intent),
  };
}

/** /api/llm/test 的请求体:provider(线协议选择)+ profile_id(已存 key 回退)。 */
function testBodyOf(input: SaveProfileInput): Record<string, unknown> {
  const body = bodyOf(input);
  // 服务端 agent.ConfigFrom(req.Provider,…) 按 provider 选线协议;缺省会落
  // anthropic,openai 系配置必须显式传 provider。
  body.provider = input.format;
  // 编辑已存 profile 时传 profile_id:api_key 留空时服务端从 DB 取已存 key 测试。
  if (input.id != null) body.profile_id = Number(input.id);
  delete body.id;
  delete body.name;
  delete body.streaming;
  delete body.rate_per_second;
  return body;
}

export const useLlmSettingsStore = create<LlmSettingsState>()((set, get) => ({
  profiles: [],
  loading: false,
  error: null,
  direct: null,
  directError: null,
  directSaving: false,
  pool: null,
  poolLoading: false,
  poolError: null,
  retryPolicy: null,
  retryError: null,
  retrySaving: false,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const r = await api<{ profiles: RawProfile[] }>("/api/llm/profiles");
      set({ profiles: (r.profiles ?? []).map(mapProfile), loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  save: async (input) => {
    // 客户端校验:名称/模型必填;新建(未存 key)时 api_key 必填
    if (!input.name.trim()) {
      set({ error: "配置名称不能为空" });
      return false;
    }
    if (!input.model.trim()) {
      set({ error: "模型名不能为空" });
      return false;
    }
    if (!input.apiKey && !input.hasStoredKey) {
      set({ error: "API Key 不能为空" });
      return false;
    }
    set({ error: null });
    try {
      await api("/api/llm/profiles", { method: "POST", body: JSON.stringify(bodyOf(input)) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "保存失败" });
      return false;
    }
  },

  activate: async (id) => {
    try {
      await api("/api/llm/profiles/active", { method: "POST", body: JSON.stringify({ id: Number(id) }) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "激活失败" });
      return false;
    }
  },

  remove: async (id) => {
    try {
      await api(`/api/llm/profiles/${id}`, { method: "DELETE" });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "删除失败" });
      return false;
    }
  },

  test: async (input) => {
    set({ error: null });
    try {
      // 真实契约:失败也返回 200,body 里 ok:false + error 文本;HTTP 层错误
      // 只在请求格式坏掉时出现。成功与否以 body.ok 为准。
      const res = await api<{ ok?: boolean; error?: string; reply?: string }>("/api/llm/test", {
        method: "POST",
        body: JSON.stringify(testBodyOf(input)),
      });
      if (res.ok === true) return true;
      set({ error: res.error || "测试失败" });
      return false;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "测试失败" });
      return false;
    }
  },

  clearError: () => set({ error: null }),

  // ---- Task 24 增量:直连供应商 / 模型池 / 重试策略 ----

  loadDirect: async () => {
    set({ directError: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/llm");
      set({ direct: mapDirect(raw) });
    } catch (e) {
      set({ directError: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  saveDirect: async (input) => {
    // 与 profile save 同一套客户端校验:provider/model 必填;无输入 key 且无已存 key 拒绝
    if (!input.provider.trim()) {
      set({ directError: "接口格式不能为空" });
      return false;
    }
    if (!input.model.trim()) {
      set({ directError: "模型名不能为空" });
      return false;
    }
    if (!input.apiKey && !input.hasStoredKey) {
      set({ directError: "API Key 不能为空" });
      return false;
    }
    set({ directError: null, directSaving: true });
    try {
      // setLLM 成功时返回 getLLM 同形 payload → 直接回填,不再多发一次 GET
      const raw = await api<Record<string, unknown>>("/api/llm", {
        method: "POST",
        body: JSON.stringify(directBodyOf(input)),
      });
      set({ direct: mapDirect(raw), directSaving: false });
      return true;
    } catch (e) {
      set({ directSaving: false, directError: e instanceof ApiError ? e.message : "保存失败" });
      return false;
    }
  },

  testDirect: async (input) => {
    set({ directError: null });
    try {
      // 与 profile test 相同的真实契约:失败也是 200 {ok:false,error},以 body.ok 为准;
      // api_key 留空时服务端回退全局已存 key(server testLLM 的兜底链)
      const res = await api<{ ok?: boolean; error?: string; reply?: string }>("/api/llm/test", {
        method: "POST",
        body: JSON.stringify(directBodyOf(input)),
      });
      if (res.ok === true) return true;
      set({ directError: res.error || "测试失败" });
      return false;
    } catch (e) {
      set({ directError: e instanceof ApiError ? e.message : "测试失败" });
      return false;
    }
  },

  fetchModels: async (input) => {
    // 拉取失败也是 200 {ok:false,error}(server pgListModels),原样透传给调用方展示
    const fallback: ModelsResult = { ok: false, models: [], error: "拉取失败" };
    try {
      const res = await api<{ ok?: boolean; models?: unknown[]; error?: string }>("/api/llm/models", {
        method: "POST",
        body: JSON.stringify({
          provider: input.provider,
          base_url: input.baseUrl ?? "",
          api_key: input.apiKey ?? "",
          proxy: input.proxy ?? "",
        }),
      });
      if (res.ok === true && Array.isArray(res.models)) {
        return { ok: true, models: res.models.filter((m): m is string => typeof m === "string") };
      }
      return { ok: false, models: [], error: res.error || "拉取失败" };
    } catch (e) {
      return { ...fallback, error: e instanceof ApiError ? e.message : fallback.error };
    }
  },

  loadPool: async () => {
    set({ poolLoading: true, poolError: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/llm/pool");
      set({ pool: mapPool(raw), poolLoading: false });
    } catch (e) {
      set({ poolLoading: false, poolError: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  resetPool: async (id) => {
    set({ poolError: null });
    try {
      // id=0 / 缺省 = 清全部熔断;响应即刷新后的 pool status
      const raw = await api<Record<string, unknown>>("/api/llm/pool/reset", {
        method: "POST",
        body: JSON.stringify({ id: id ? Number(id) : 0 }),
      });
      set({ pool: mapPool(raw) });
      return true;
    } catch (e) {
      set({ poolError: e instanceof ApiError ? e.message : "恢复失败" });
      return false;
    }
  },

  loadRetryPolicy: async () => {
    set({ retryError: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/llm/retry-policy");
      set({ retryPolicy: mapRetryPolicy(raw) });
    } catch (e) {
      set({ retryError: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  saveRetryPolicy: async (p) => {
    set({ retryError: null, retrySaving: true });
    try {
      // 服务端 clamp 后回传保存值(越界值被拉回 [-1,20]×[0,1h]),以响应为准回填
      const raw = await api<Record<string, unknown>>("/api/llm/retry-policy", {
        method: "POST",
        body: JSON.stringify(retryBodyOf(p)),
      });
      set({ retryPolicy: mapRetryPolicy(raw), retrySaving: false });
      return true;
    } catch (e) {
      set({ retrySaving: false, retryError: e instanceof ApiError ? e.message : "保存失败" });
      return false;
    }
  },
}));
