// stores/useSystemSettingsStore.ts — 系统设置域(大 settings JSON / 出口代理探测 / 代理池 /
// 网络搜索 / python 解释器 / MCP 服务端与令牌)。映射与 body 构造在 systemSettings/systemSettingsDomain.ts。
// server 契约(逐一 grep 核实:server/server.go:1010-1031/1083/1095-1098 路由注册):
// - GET /api/settings → 大 JSON;PUT /api/settings(指针字段部分更新)→ 返回更新后全量 payload
//   (注意:没有独立 GET/PUT /api/settings/proxy 路由,出口代理 global_proxy/web_search_proxy/
//   show_egress_ip/egress_probe_url 都在大 JSON 里,经 save() 提交)
// - POST /api/settings/proxy/test body {global_proxy, probe_url?} → egressReport
//   (出口 IP 在 checks[key=direct|global].result.exit_ip —— egress-ip-banner 语义)
// - GET /api/settings/proxy-pool;POST …/import {text};PUT/DELETE …/{id};
//   POST …/{id}/test | /test-all | /{id}/activate
// - POST /api/settings/web-search/test;POST /api/settings/python/detect(404 = 未检测到)
// - GET/PUT /api/mcp-server/settings(enabled 开关);GET/POST /api/mcp-server/tokens
//   (POST → 201 {token 明文只回一次, item});POST /{id}/revoke;DELETE /{id}
// 非目标(brief 裁剪):/api/settings/basic-auth 不接;更新卡为静态说明,不发任何 update 请求。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { ProxyPoolEntry, SystemSettings } from "../lib/types";
import {
  mapEgressReport,
  mapMcpSettings,
  mapMcpToken,
  mapPool,
  mapPoolEntry,
  mapSettings,
  mcpTokenBody,
  settingsBody,
  exitIpOf,
  type EgressReport,
  type McpServerSettingsView,
  type McpServerTokenView,
  type McpTokenDraft,
  type ProxyImportError,
  type ProxyPoolView,
} from "./systemSettings/systemSettingsDomain";

// 组件/测试常用的域工具从 store 入口再导出(settingsBody 白名单构造等)
export { settingsBody, exitIpOf } from "./systemSettings/systemSettingsDomain";

interface SystemSettingsState {
  settings: SystemSettings | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  /** 出口探测报告(设置页顶部横幅使用) */
  egressReport: EgressReport | null;
  egressTesting: boolean;
  egressError: string | null;
  pool: ProxyPoolView | null;
  poolLoading: boolean;
  poolSaving: boolean;
  importErrors: ProxyImportError[];
  webSearchTest: { ok: boolean; count: number | null; backend: string; error: string | null } | null;
  webSearchTesting: boolean;
  pythonError: string | null;
  mcpSettings: McpServerSettingsView | null;
  mcpTokens: McpServerTokenView[];
  mcpLoading: boolean;
  mcpSaving: boolean;
  /** 新建令牌的明文(只展示一次,确认后清除) */
  createdToken: string | null;

  load: () => Promise<void>;
  save: (patch: Partial<SystemSettings>) => Promise<void>;
  testEgress: (globalProxy: string, probeUrl?: string) => Promise<EgressReport>;
  loadPool: () => Promise<void>;
  /** 代理全部不可用时切到直连；刷新池与设置。 */
  setEgressDirect: () => Promise<void>;
  importPool: (text: string) => Promise<void>;
  updatePoolEntry: (id: string, patch: Partial<Pick<ProxyPoolEntry, "url" | "name" | "remark" | "enabled">>) => Promise<void>;
  deletePoolEntry: (id: string) => Promise<void>;
  testPoolEntry: (id: string) => Promise<{ ok: boolean; exitIp: string; latencyMs: number; error?: string }>;
  testAllPool: () => Promise<void>;
  activatePoolEntry: (id: string) => Promise<void>;
  testWebSearch: (input: { backend: string; proxy?: string; braveKey?: string; tavilyKey?: string; deepseekKey?: string }) => Promise<void>;
  detectPython: () => Promise<void>;
  loadMcp: () => Promise<void>;
  saveMcpSettings: (patch: { enabled?: boolean; allowedIps?: string[]; trustedProxies?: string[] }) => Promise<void>;
  createMcpToken: (draft: McpTokenDraft) => Promise<string>;
  clearCreatedToken: () => void;
  revokeMcpToken: (id: number) => Promise<void>;
  deleteMcpToken: (id: number) => Promise<void>;
  /** 直连出口 IP(①,探测报告而来;空 = 未测/失败/跳过) */
  directExitIp: () => string;
  /** 经全局代理的出口 IP(②) */
  globalExitIp: () => string;
  reset: () => void;
}

const initialState = {
  settings: null,
  loading: false,
  saving: false,
  error: null,
  egressReport: null,
  egressTesting: false,
  egressError: null,
  pool: null,
  poolLoading: false,
  poolSaving: false,
  importErrors: [] as ProxyImportError[],
  webSearchTest: null,
  webSearchTesting: false,
  pythonError: null,
  mcpSettings: null,
  mcpTokens: [] as McpServerTokenView[],
  mcpLoading: false,
  mcpSaving: false,
  createdToken: null,
};

function errMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : e instanceof Error ? e.message : fallback;
}

// load 过期响应守卫(先例 stores/agents/agentsGuard.ts 的 epoch 模式):
// 出口 IP 横幅 10s 轮询会反复调 load(),若某轮 GET 在途时用户保存(save 落库新值),
// 旧 GET 的快照后到会把刚保存的值回显覆盖 —— 序号比对,慢的旧响应一律丢弃。
let loadSeq = 0;
let loadInFlight = 0;

export const useSystemSettingsStore = create<SystemSettingsState>()((set, get) => ({
  ...initialState,

  load: async () => {
    const seq = ++loadSeq;
    loadInFlight++;
    set({ loading: true, error: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/settings");
      if (seq !== loadSeq) return; // 过期:已有更新的 load/save 接管状态
      set({ settings: mapSettings(raw), loading: false });
    } catch (e) {
      if (seq !== loadSeq) return;
      set({ loading: false, error: errMessage(e, "设置加载失败") });
    } finally {
      loadInFlight--;
      // 被作废且已无在途 load(如被 save 作废):不能把 loading 永久留在 true
      if (seq !== loadSeq && loadInFlight === 0) set({ loading: false });
    }
  },

  save: async (patch) => {
    loadSeq++; // 作废在途 GET:保存落地后,旧快照不得回显
    set({ saving: true, error: null });
    try {
      // PUT 返回更新后的全量 payload → 直接回填,避免再发一次 GET
      const raw = await api<Record<string, unknown>>("/api/settings", { method: "PUT", body: JSON.stringify(settingsBody(patch)) });
      set({ settings: mapSettings(raw), saving: false });
    } catch (e) {
      set({ saving: false, error: errMessage(e, "保存失败") });
      throw e;
    }
  },

  testEgress: async (globalProxy, probeUrl) => {
    set({ egressTesting: true, egressError: null });
    try {
      const body: Record<string, unknown> = { global_proxy: globalProxy };
      if (probeUrl !== undefined) body.probe_url = probeUrl;
      const raw = await api<Record<string, unknown>>("/api/settings/proxy/test", { method: "POST", body: JSON.stringify(body) });
      const report = mapEgressReport(raw);
      set({ egressReport: report, egressTesting: false });
      return report;
    } catch (e) {
      set({ egressTesting: false, egressError: errMessage(e, "探测失败") });
      throw e;
    }
  },

  loadPool: async () => {
    set({ poolLoading: true });
    try {
      const raw = await api<Record<string, unknown>>("/api/settings/proxy-pool");
      set({ pool: mapPool(raw), poolLoading: false });
    } catch (e) {
      set({ poolLoading: false, error: errMessage(e, "代理池加载失败") });
    }
  },

  setEgressDirect: async () => {
    try {
      await api("/api/egress/direct", { method: "POST", body: "{}" });
      await Promise.all([get().loadPool(), get().load()]);
    } catch (e) {
      set({ error: errMessage(e, "切换直连失败") });
      throw e;
    }
  },

  importPool: async (text) => {
    set({ poolSaving: true, importErrors: [], error: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/settings/proxy-pool/import", { method: "POST", body: JSON.stringify({ text }) });
      const errs = Array.isArray(raw.errors) ? (raw.errors as Record<string, unknown>[]) : [];
      set({
        pool: mapPool(raw),
        importErrors: errs.map((e) => ({
          line: typeof e.line === "number" ? e.line : 0,
          input: typeof e.input === "string" ? e.input : "",
          error: typeof e.error === "string" ? e.error : "",
        })),
        poolSaving: false,
      });
    } catch (e) {
      set({ poolSaving: false, error: errMessage(e, "导入失败") });
      throw e;
    }
  },

  updatePoolEntry: async (id, patch) => {
    set({ poolSaving: true, error: null });
    try {
      const body: Record<string, unknown> = {};
      if (patch.url !== undefined) body.url = patch.url;
      if (patch.name !== undefined) body.name = patch.name;
      if (patch.remark !== undefined) body.remark = patch.remark;
      if (patch.enabled !== undefined) body.enabled = patch.enabled;
      const raw = await api<Record<string, unknown>>(`/api/settings/proxy-pool/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
      const entryRaw = (raw.entry ?? null) as Record<string, unknown> | null;
      const pool = get().pool;
      if (pool && entryRaw) {
        const entry = mapPoolEntry(entryRaw);
        set({ pool: { ...pool, entries: pool.entries.map((e) => (e.id === id ? entry : e)) } });
      }
      set({ poolSaving: false });
    } catch (e) {
      set({ poolSaving: false, error: errMessage(e, "更新失败") });
      throw e;
    }
  },

  deletePoolEntry: async (id) => {
    set({ poolSaving: true, error: null });
    try {
      await api(`/api/settings/proxy-pool/${encodeURIComponent(id)}`, { method: "DELETE" });
      await get().loadPool();
      set({ poolSaving: false });
    } catch (e) {
      set({ poolSaving: false, error: errMessage(e, "删除失败") });
      throw e;
    }
  },

  testPoolEntry: async (id) => {
    const raw = await api<Record<string, unknown>>(`/api/settings/proxy-pool/${encodeURIComponent(id)}/test`, { method: "POST" });
    const resultRaw = (raw.result ?? {}) as Record<string, unknown>;
    const result = {
      ok: !!raw.ok && !!resultRaw.ok,
      exitIp: typeof resultRaw.exit_ip === "string" ? resultRaw.exit_ip : "",
      latencyMs: typeof resultRaw.latency_ms === "number" ? resultRaw.latency_ms : 0,
      error: typeof resultRaw.error === "string" ? resultRaw.error : undefined,
    };
    return result;
  },

  testAllPool: async () => {
    set({ poolSaving: true, error: null });
    try {
      // 响应 entries 带 latency_ms/egress_ip/health —— 直接回填池(时延在列表可见)
      const raw = await api<Record<string, unknown>>("/api/settings/proxy-pool/test-all", { method: "POST" });
      const pool = get().pool;
      const next = mapPool(raw);
      set({ pool: pool ? { ...pool, entries: next.entries, activeId: next.activeId, switchLog: next.switchLog } : next, poolSaving: false });
    } catch (e) {
      set({ poolSaving: false, error: errMessage(e, "批量测试失败") });
      throw e;
    }
  },

  activatePoolEntry: async (id) => {
    set({ poolSaving: true, error: null });
    try {
      const raw = await api<Record<string, unknown>>(`/api/settings/proxy-pool/${encodeURIComponent(id)}/activate`, { method: "POST" });
      const pool = get().pool;
      if (pool) {
        set({
          pool: {
            ...pool,
            activeId: typeof raw.active_id === "string" ? raw.active_id : id,
            activeProxy: typeof raw.active_proxy === "string" ? raw.active_proxy : pool.activeProxy,
          },
        });
      }
      set({ poolSaving: false });
    } catch (e) {
      set({ poolSaving: false, error: errMessage(e, "激活失败") });
      throw e;
    }
  },

  testWebSearch: async (input) => {
    set({ webSearchTesting: true, error: null });
    const body: Record<string, unknown> = { web_search_backend: input.backend };
    if (input.proxy !== undefined) body.web_search_proxy = input.proxy;
    if (input.braveKey) body.brave_search_api_key = input.braveKey;
    if (input.tavilyKey) body.tavily_search_api_key = input.tavilyKey;
    if (input.deepseekKey) body.deepseek_search_api_key = input.deepseekKey;
    try {
      const raw = await api<Record<string, unknown>>("/api/settings/web-search/test", { method: "POST", body: JSON.stringify(body) });
      set({
        webSearchTest: {
          ok: !!raw.ok,
          count: typeof raw.count === "number" ? raw.count : null,
          backend: typeof raw.backend === "string" ? raw.backend : input.backend,
          error: typeof raw.error === "string" ? raw.error : null,
        },
        webSearchTesting: false,
      });
    } catch (e) {
      set({ webSearchTesting: false, error: errMessage(e, "测试失败") });
      throw e;
    }
  },

  detectPython: async () => {
    set({ pythonError: null });
    try {
      const raw = await api<Record<string, unknown>>("/api/settings/python/detect", { method: "POST" });
      const path = typeof raw.python_interpreter === "string" ? raw.python_interpreter : "";
      const settings = get().settings;
      if (settings) set({ settings: { ...settings, pythonInterpreter: path } });
    } catch (e) {
      set({ pythonError: errMessage(e, "未检测到 python") });
      throw e;
    }
  },

  loadMcp: async () => {
    set({ mcpLoading: true, error: null });
    try {
      const [settingsRaw, tokensRaw] = await Promise.all([
        api<Record<string, unknown>>("/api/mcp-server/settings"),
        api<{ tokens?: Record<string, unknown>[] }>("/api/mcp-server/tokens"),
      ]);
      set({
        mcpSettings: mapMcpSettings(settingsRaw),
        mcpTokens: (tokensRaw.tokens ?? []).map(mapMcpToken),
        mcpLoading: false,
      });
    } catch (e) {
      set({ mcpLoading: false, error: errMessage(e, "MCP 服务端加载失败") });
    }
  },

  saveMcpSettings: async (patch) => {
    set({ mcpSaving: true, error: null });
    try {
      const body: Record<string, unknown> = {};
      if (patch.enabled !== undefined) body.enabled = patch.enabled;
      if (patch.allowedIps !== undefined) body.allowed_ips = patch.allowedIps;
      if (patch.trustedProxies !== undefined) body.trusted_proxies = patch.trustedProxies;
      // PUT 返回保存后的设置(getMCPServerSettings 复用)→ 直接回填
      const raw = await api<Record<string, unknown>>("/api/mcp-server/settings", { method: "PUT", body: JSON.stringify(body) });
      set({ mcpSettings: mapMcpSettings(raw), mcpSaving: false });
    } catch (e) {
      set({ mcpSaving: false, error: errMessage(e, "保存失败") });
      throw e;
    }
  },

  createMcpToken: async (draft) => {
    set({ mcpSaving: true, error: null });
    try {
      // 201 {token(明文只回一次), item} —— 明文存 createdToken,确认后 clearCreatedToken
      const raw = await api<{ token?: string; item?: Record<string, unknown> }>("/api/mcp-server/tokens", {
        method: "POST",
        body: JSON.stringify(mcpTokenBody(draft)),
      });
      const item = raw.item as Record<string, unknown> | undefined;
      set({
        createdToken: typeof raw.token === "string" ? raw.token : null,
        mcpTokens: item ? [...get().mcpTokens, mapMcpToken(item)] : get().mcpTokens,
        mcpSaving: false,
      });
      return typeof raw.token === "string" ? raw.token : "";
    } catch (e) {
      set({ mcpSaving: false, error: errMessage(e, "创建失败") });
      throw e;
    }
  },

  clearCreatedToken: () => set({ createdToken: null }),

  revokeMcpToken: async (id) => {
    set({ mcpSaving: true, error: null });
    try {
      await api(`/api/mcp-server/tokens/${id}/revoke`, { method: "POST" });
      set({ mcpTokens: get().mcpTokens.map((t) => (t.id === id ? { ...t, revoked: true } : t)), mcpSaving: false });
    } catch (e) {
      set({ mcpSaving: false, error: errMessage(e, "吊销失败") });
      throw e;
    }
  },

  deleteMcpToken: async (id) => {
    set({ mcpSaving: true, error: null });
    try {
      await api(`/api/mcp-server/tokens/${id}`, { method: "DELETE" });
      set({ mcpTokens: get().mcpTokens.filter((t) => t.id !== id), mcpSaving: false });
    } catch (e) {
      set({ mcpSaving: false, error: errMessage(e, "删除失败") });
      throw e;
    }
  },

  directExitIp: () => exitIpOf(get().egressReport, "direct"),
  globalExitIp: () => exitIpOf(get().egressReport, "global"),

  reset: () => {
    loadSeq++; // 作废在途响应
    set({ ...initialState });
  },
}));
