// stores/useHttpInterceptStore.ts — Burp 式 HTTP 拦截工作台 store。
// server 契约(server/traffic_intercept.go):
// - GET|PUT /api/traffic/intercept      → InterceptState{enabled,rules,timeout_seconds,max_pending,pending_count}
// - GET /api/traffic/intercept/pending  → PendingEntry[]{id,direction,method,url,status_code,raw(base64),created_at,deadline}
// - POST /api/traffic/intercept/pending/{id}/decide body {action,raw} → {ok:true};未知 id → 404
// - GET /api/traffic/intercept/pending/stream → SSE:事件名恒为 pending,data 是全量队列快照
//   (入队/出队/超时/关闭都广播最新快照,前端整体替换即可)。
// SSE 连接用 refcount 管理:acquire/release 配对,归零才 close(Review Focus 4)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { openSSE } from "../lib/sse";

export interface InterceptRule {
  host: string;
  path: string;
}

export interface InterceptStateDto {
  enabled: boolean;
  rules: InterceptRule[];
  timeout_seconds: number;
  max_pending: number;
  pending_count: number;
}

export interface PendingEntryDto {
  id: string;
  direction: "request" | "response";
  method: string;
  url: string;
  status_code: number;
  /** base64(原始报文字节);展示用 decodePendingRaw 解 UTF-8 文本 */
  raw: string;
  created_at: string;
  /** RFC3339;倒计时据此渲染 */
  deadline: string;
}

export type InterceptAction = "forward" | "forward_modified" | "drop";

interface HttpInterceptState {
  /** 流量捕获功能是否可用(Traffic 未启用时端点 503 → false) */
  available: boolean;
  state: InterceptStateDto | null;
  pending: PendingEntryDto[];
  selectedId: string | null;
  /** id → 编辑中的报文文本(未编辑项展示 decodePendingRaw(entry.raw)) */
  drafts: Record<string, string>;
  sseConnected: boolean;
  /** 最近一次决策失败信息(如挂起项已被超时放行) */
  error?: string;
  load: () => Promise<void>;
  toggle: () => Promise<void>;
  saveConfig: (rules: InterceptRule[], timeoutSeconds: number) => Promise<void>;
  decide: (id: string, action: InterceptAction) => Promise<boolean>;
  select: (id: string | null) => void;
  setDraft: (id: string, raw: string) => void;
  /** SSE 订阅计数 +1;首次调用建立连接 */
  acquire: () => void;
  /** SSE 订阅计数 -1;归零时关闭连接 */
  release: () => void;
  reset: () => void;
}

let sseRefs = 0;
let sseClose: (() => void) | null = null;

export const useHttpInterceptStore = create<HttpInterceptState>()((set, get) => ({
  available: true,
  state: null,
  pending: [],
  selectedId: null,
  drafts: {},
  sseConnected: false,

  load: async () => {
    try {
      const [state, pending] = await Promise.all([
        api<InterceptStateDto>("/api/traffic/intercept"),
        api<PendingEntryDto[]>("/api/traffic/intercept/pending"),
      ]);
      set({ available: true, state, pending });
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        set({ available: false });
        return;
      }
      throw err;
    }
  },

  toggle: async () => {
    const cur = get().state;
    if (!cur) return;
    const next = { ...cur, enabled: !cur.enabled };
    const updated = await api<InterceptStateDto>("/api/traffic/intercept", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: next.enabled, rules: next.rules, timeout_seconds: next.timeout_seconds }),
    });
    set({ state: updated });
  },

  saveConfig: async (rules, timeoutSeconds) => {
    const cur = get().state;
    const enabled = cur?.enabled ?? false;
    const updated = await api<InterceptStateDto>("/api/traffic/intercept", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled, rules, timeout_seconds: timeoutSeconds }),
    });
    set({ state: updated });
  },

  decide: async (id, action) => {
    // 编辑草稿优先;未编辑则送解码后的原始报文(编辑器展示的内容即决策内容,
    // 「修改后放行」不编辑 = 原文重发,而非空 raw 被服务端 400 拒绝)。
    const entry = get().pending.find((e) => e.id === id);
    const raw = get().drafts[id] ?? (entry ? decodePendingRaw(entry.raw) : "");
    try {
      await api<{ ok: boolean }>(`/api/traffic/intercept/pending/${encodeURIComponent(id)}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, raw }),
      });
    } catch (err) {
      if (err instanceof ApiError) {
        set({ error: err.message });
        return false;
      }
      throw err;
    }
    set({
      error: undefined,
      // 乐观移除;server 的下一次全量快照语义一致
      pending: get().pending.filter((e) => e.id !== id),
      drafts: (() => {
        const d = { ...get().drafts };
        delete d[id];
        return d;
      })(),
      selectedId: get().selectedId === id ? null : get().selectedId,
    });
    return true;
  },

  select: (id) => set({ selectedId: id }),
  setDraft: (id, raw) => set({ drafts: { ...get().drafts, [id]: raw } }),

  acquire: () => {
    sseRefs += 1;
    if (sseRefs > 1 || sseClose) return;
    sseClose = openSSE(
      "/api/traffic/intercept/pending/stream",
      (data, event) => {
        if (event === "pending") set({ pending: (data as PendingEntryDto[]) ?? [] });
      },
      {
        events: ["pending"],
        onOpen: () => set({ sseConnected: true }),
        onError: () => set({ sseConnected: false }),
      },
    );
  },

  release: () => {
    sseRefs = Math.max(0, sseRefs - 1);
    if (sseRefs === 0 && sseClose) {
      sseClose();
      sseClose = null;
      set({ sseConnected: false });
    }
  },

  reset: () => {
    if (sseClose) {
      sseClose();
      sseClose = null;
    }
    sseRefs = 0;
    set({
      available: true,
      state: null,
      pending: [],
      selectedId: null,
      drafts: {},
      sseConnected: false,
      error: undefined,
    });
  },
}));

/** base64(报文字节) → UTF-8 文本;解码失败返回原文兜底。 */
export function decodePendingRaw(b64: string): string {
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return b64;
  }
}
