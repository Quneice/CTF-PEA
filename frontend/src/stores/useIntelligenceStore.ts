// stores/useIntelligenceStore.ts — 任务/资产情报(参数化端点)。
// server 契约(server/server.go 路由注册 + server/intelligence.go + credentials.go):
// - GET   /api/tasks/{id}/intelligence?kind=&status=&q=&limit=&offset= → IntelligencePage{items,total,counts,enabled,credential_agent_enabled,credential_traffic_binding}
// - GET   /api/assets/{id}/intelligence?…                               → 同形(scope=assets 包装,路径切换)
// - GET   …/intelligence/{intelID}                                      → Intelligence 单条(inherited 回填)
// - PATCH /api/tasks/{id}/intelligence/{intelID}  body {status}         → {updated:true}(server 仅注册 task 域)
// - POST  /api/tasks/{id}/intelligence/{intelID}/credentials/retry      → 202 {queued:true}(server 仅注册 task 域)
// - GET   …/intelligence/{intelID}/traffic/{trafficID}                  → {reference,req,resp,unavailable}
// 资产源(Task 17 复用)无 PATCH/retry 端点 → store 层直接拒绝并置文案,不发请求。
// 关联流量按 intelligence 端点轻量拉取(reference 片段 + 原始 req/resp),
// 不复用 CapturedTrafficViewer(那是按 findingId 组织的证据绑定查看器,端点不同)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { CredentialAccount, CredentialTraffic, IntelligenceItem, IntelligenceKind } from "../lib/types";

/** 情报源:task 域走 /tasks/{id}/intelligence*,asset 域走 /assets/{id}/intelligence*。 */
export type IntelligenceSource = { type: "task"; id: number } | { type: "asset"; id: number };

/** 关联流量详情(server credentialTrafficDetail 响应)。 */
export interface IntelTrafficDetail {
  reference: CredentialTraffic | null;
  req: string;
  resp: string;
  unavailable: boolean;
}

interface IntelligencePage {
  items: IntelligenceItem[];
  total: number;
  counts: Record<string, number>;
  enabled: boolean;
  credentialAgentEnabled: boolean;
  credentialTrafficBinding: boolean;
}

interface RawCredentials {
  state?: string;
  method?: string;
  accounts?: CredentialAccount[] | null;
  traffic?: CredentialTraffic[] | null;
  traffic_state?: string;
  traffic_note?: string;
  note?: string;
  error?: string;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  processed_at?: string;
}

interface RawItem {
  id?: number;
  task_id?: number;
  node_id?: number | null;
  kind?: string;
  title?: string;
  content?: string;
  evidence?: string;
  confidence?: string;
  status?: string;
  asset_ids?: number[];
  worker?: string;
  created_at?: string;
  updated_at?: string;
  inherited?: boolean;
  source_session?: string;
  credentials?: RawCredentials | null;
}

interface RawPage {
  items?: RawItem[];
  total?: number;
  counts?: Record<string, number>;
  enabled?: boolean;
  credential_agent_enabled?: boolean;
  credential_traffic_binding?: boolean;
}

interface RawTrafficDetail {
  reference?: CredentialTraffic | null;
  req?: string;
  resp?: string;
  unavailable?: boolean;
}

function mapCredentials(c?: RawCredentials | null): IntelligenceItem["credentials"] {
  if (!c) return undefined;
  return {
    state: (c.state ?? "") as NonNullable<IntelligenceItem["credentials"]>["state"],
    method: c.method as IntelligenceItem["credentials"] extends { method?: infer M } ? M : never,
    accounts: c.accounts ?? null,
    traffic: c.traffic ?? null,
    trafficState: c.traffic_state ?? "",
    trafficNote: c.traffic_note,
    note: c.note,
    error: c.error,
    model: c.model,
    inputTokens: Number(c.input_tokens ?? 0),
    outputTokens: Number(c.output_tokens ?? 0),
    processedAt: c.processed_at,
  };
}

function mapItem(r: RawItem): IntelligenceItem {
  return {
    id: Number(r.id ?? 0),
    taskId: Number(r.task_id ?? 0),
    nodeId: r.node_id != null ? Number(r.node_id) : undefined,
    kind: (r.kind ?? "lead") as IntelligenceKind,
    title: r.title ?? "",
    content: r.content ?? "",
    evidence: r.evidence ?? "",
    confidence: r.confidence === "observed" ? "observed" : "inferred",
    status: r.status ?? "",
    assetIds: r.asset_ids ?? [],
    worker: r.worker ?? "",
    createdAt: r.created_at ?? "",
    updatedAt: r.updated_at ?? "",
    inherited: Boolean(r.inherited),
    sourceSession: r.source_session || undefined,
    credentials: mapCredentials(r.credentials),
  };
}

function mapPage(r: RawPage): IntelligencePage {
  return {
    items: (r.items ?? []).map(mapItem),
    total: Number(r.total ?? 0),
    counts: r.counts ?? {},
    enabled: Boolean(r.enabled),
    credentialAgentEnabled: Boolean(r.credential_agent_enabled),
    credentialTrafficBinding: Boolean(r.credential_traffic_binding),
  };
}

/** 端点基路径:参数化核心 —— task/asset 两域共用同一组件与 store。 */
function intelPath(source: IntelligenceSource, suffix = ""): string {
  const base = source.type === "task" ? `/api/tasks/${source.id}` : `/api/assets/${source.id}`;
  return `${base}/intelligence${suffix}`;
}

interface IntelligenceState {
  source: IntelligenceSource | null;
  items: IntelligenceItem[];
  total: number;
  counts: Record<string, number>;
  enabled: boolean;
  credentialAgentEnabled: boolean;
  credentialTrafficBinding: boolean;
  /** kind 筛选('' = 全部) */
  kindFilter: string;
  /** status 筛选('' = 全部;仅选中 kind 时可用) */
  statusFilter: string;
  /** 搜索词(server q 参数,≤500 字符) */
  query: string;
  /** 1 起始页码(server offset = (page-1)*pageSize) */
  page: number;
  pageSize: number;
  loading: boolean;
  error: string | null;
  /** 详情抽屉数据 */
  detail: IntelligenceItem | null;
  detailLoading: boolean;
  detailError: string | null;
  /** PATCH status / retry 共用的操作态与失败文案 */
  mutating: boolean;
  retrying: boolean;
  mutateError: string | null;
  /** 关联流量查看 */
  traffic: IntelTrafficDetail | null;
  trafficLoading: boolean;
  trafficError: string | null;

  /** 切换情报源:重置筛选并加载(asset 域 Task 17 复用同一入口) */
  setSource: (source: IntelligenceSource) => Promise<void>;
  load: () => Promise<void>;
  setKindFilter: (kind: string) => Promise<void>;
  setStatusFilter: (status: string) => Promise<void>;
  setQuery: (q: string) => Promise<void>;
  setPage: (page: number) => Promise<void>;
  loadDetail: (intelId: number) => Promise<void>;
  clearDetail: () => void;
  /** PATCH status(仅 task 域;server 未注册资产域端点) */
  updateStatus: (intelId: number, status: string) => Promise<boolean>;
  /** 凭据重试(仅 task 域;server 未注册资产域端点) */
  retryCredentials: (intelId: number) => Promise<boolean>;
  loadTraffic: (intelId: number, trafficId: string) => Promise<void>;
  closeTraffic: () => void;
  reset: () => void;
}

export const useIntelligenceStore = create<IntelligenceState>()((set, get) => {
  /** 请求序号:筛选/页码快速切换时丢弃迟到响应,只落最后一次请求的结果。 */
  let seq = 0;

  const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "加载失败");

  return {
    source: null,
    items: [],
    total: 0,
    counts: {},
    enabled: true,
    credentialAgentEnabled: false,
    credentialTrafficBinding: false,
    kindFilter: "",
    statusFilter: "",
    query: "",
    page: 1,
    pageSize: 25,
    loading: false,
    error: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    mutating: false,
    retrying: false,
    mutateError: null,
    traffic: null,
    trafficLoading: false,
    trafficError: null,

    setSource: async (source) => {
      // 重置筛选并加载;重复设置同一 source 也强制重拉(面板挂载/轮询语义简单可靠)
      set({
        source,
        items: [],
        total: 0,
        counts: {},
        kindFilter: "",
        statusFilter: "",
        query: "",
        page: 1,
        error: null,
        detail: null,
        traffic: null,
        mutateError: null,
      });
      await get().load();
    },

    load: async () => {
      const { source, kindFilter, statusFilter, query, page, pageSize } = get();
      if (!source) return;
      const current = ++seq;
      const params = new URLSearchParams();
      params.set("limit", String(pageSize));
      params.set("offset", String((page - 1) * pageSize));
      if (kindFilter) params.set("kind", kindFilter);
      if (statusFilter) params.set("status", statusFilter);
      if (query) params.set("q", query);
      set({ loading: true, error: null });
      try {
        const r = await api<RawPage>(`${intelPath(source)}?${params.toString()}`);
        // 迟到的旧请求不覆盖新筛选下的结果
        if (current !== seq) return;
        const p = mapPage(r);
        set({ ...p, loading: false });
      } catch (e) {
        if (current !== seq) return;
        set({ loading: false, error: messageOf(e) });
      }
    },

    setKindFilter: async (kind) => {
      set({ kindFilter: kind, statusFilter: "", page: 1 });
      await get().load();
    },

    setStatusFilter: async (status) => {
      set({ statusFilter: status, page: 1 });
      await get().load();
    },

    setQuery: async (q) => {
      set({ query: q, page: 1 });
      await get().load();
    },

    setPage: async (page) => {
      set({ page: Math.max(1, page) });
      await get().load();
    },

    loadDetail: async (intelId) => {
      const { source } = get();
      if (!source) return;
      set({ detailLoading: true, detailError: null, detail: null });
      try {
        const r = await api<RawItem>(intelPath(source, `/${intelId}`));
        set({ detail: mapItem(r), detailLoading: false });
      } catch (e) {
        set({ detailLoading: false, detailError: messageOf(e), detail: null });
      }
    },

    clearDetail: () => set({ detail: null, detailLoading: false, detailError: null }),

    updateStatus: async (intelId, status) => {
      const { source } = get();
      if (!source) return false;
      // server 只注册了 task 域 PATCH;asset 域给出明确文案而非 404
      if (source.type !== "task") {
        set({ mutateError: "资产维度的情报状态由所属任务维护,请在任务详情中修改" });
        return false;
      }
      set({ mutating: true, mutateError: null });
      try {
        await api<{ updated: boolean }>(intelPath(source, `/${intelId}`), {
          method: "PATCH",
          body: JSON.stringify({ status }),
        });
        const patch = (i: IntelligenceItem) => (i.id === intelId ? { ...i, status } : i);
        set((s) => ({
          mutating: false,
          items: s.items.map(patch),
          detail: s.detail && s.detail.id === intelId ? { ...s.detail, status } : s.detail,
        }));
        return true;
      } catch (e) {
        set({ mutating: false, mutateError: messageOf(e) });
        return false;
      }
    },

    retryCredentials: async (intelId) => {
      const { source } = get();
      if (!source) return false;
      // server 只注册了 task 域 retry;asset 域给出明确文案而非 404
      if (source.type !== "task") {
        set({ mutateError: "凭据重试仅在任务详情中可用" });
        return false;
      }
      set({ retrying: true, mutateError: null });
      try {
        await api<{ queued: boolean }>(intelPath(source, `/${intelId}/credentials/retry`), { method: "POST" });
        set({ retrying: false });
        return true;
      } catch (e) {
        set({ retrying: false, mutateError: messageOf(e) });
        return false;
      }
    },

    loadTraffic: async (intelId, trafficId) => {
      const { source } = get();
      if (!source) return;
      set({ traffic: null, trafficLoading: true, trafficError: null });
      try {
        const r = await api<RawTrafficDetail>(intelPath(source, `/${intelId}/traffic/${encodeURIComponent(trafficId)}`));
        set({
          traffic: {
            reference: r.reference ?? null,
            req: r.req ?? "",
            resp: r.resp ?? "",
            unavailable: Boolean(r.unavailable),
          },
          trafficLoading: false,
        });
      } catch (e) {
        set({ traffic: null, trafficLoading: false, trafficError: messageOf(e) });
      }
    },

    closeTraffic: () => set({ traffic: null, trafficLoading: false, trafficError: null }),

    reset: () =>
      set({
        source: null,
        items: [],
        total: 0,
        counts: {},
        enabled: true,
        credentialAgentEnabled: false,
        credentialTrafficBinding: false,
        kindFilter: "",
        statusFilter: "",
        query: "",
        page: 1,
        loading: false,
        error: null,
        detail: null,
        detailLoading: false,
        detailError: null,
        mutating: false,
        retrying: false,
        mutateError: null,
        traffic: null,
        trafficLoading: false,
        trafficError: null,
      }),
  };
});
