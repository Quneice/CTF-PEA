// stores/useCoverageStore.ts — 任务覆盖图(coverage tab)数据面:图 / 节点抽屉 refs / 拓扑映射轮询。
// 契约(server/server.go 2109/2131 路由 + server/task_asset_mapping.go,已 grep 核实):
// - GET /api/tasks/{id}/coverage-graph → {nodes: CoverageGraphNode[], edges: [{src,dst}]}
//   (db/task_scope.go:kind 七值 company|root_domain|subdomain|ip|service|app|endpoint;
//    节点 snake_case:in_scope/asset_id/company_id/root_domain/service_type/app_name/
//    page_title/status_code/zone/zone_reason → 此处统一映射为桌面 camelCase)
// - GET /api/tasks/{id}/asset-refs?asset_id= → {intents[],facts[],findings[]},每条
//   {id,kind,state,summary,source_task_id?,inherited?}(node drawer 关联意图/事实/发现)
// - POST /api/tasks/{id}/topology-mapping → 202 {status:"accepted",agent_key,conversation_id}
//   (server 起 asset_mapper 可见会话;503 = agent 未启用/会话服务不可用)
// - GET /api/tasks/{id}/topology-mapping/status → {running:boolean, conversation_id?};
//   server 没有 state 字段,终态即 running:false —— 轮询在 false 时停止(短暂失败继续轮)
import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { defaultCollapsed, isCoverageKind, ZONES } from "../lib/coverageLayout";
import type { CoverageGraphEdge, CoverageGraphNode } from "../lib/types";

/** 大组默认折叠阈值(对照上游每组默认展示 12 个的语义)。 */
export const SEED_COLLAPSE_LIMIT = 12;
/** 拓扑映射状态轮询间隔(ms);与上游一致 2s。 */
export const MAPPING_POLL_MS = 2000;

/** server CoverageGraphNode 的 snake_case 原始形状。 */
export interface RawCoverageNode {
  key?: unknown;
  kind?: unknown;
  label?: unknown;
  tested?: unknown;
  in_scope?: unknown;
  asset_id?: unknown;
  company_id?: unknown;
  domain?: unknown;
  root_domain?: unknown;
  ip?: unknown;
  url?: unknown;
  port?: unknown;
  service_type?: unknown;
  app_name?: unknown;
  page_title?: unknown;
  status_code?: unknown;
  zone?: unknown;
  zone_reason?: unknown;
  // 内网资产模型
  segment_id?: unknown;
  segment_layer?: unknown;
  segment_label?: unknown;
  via_pivot_id?: unknown;
  pivot_kind?: unknown;
  pivot_status?: unknown;
  access_kind?: unknown;
  access_privilege?: unknown;
  detail_kind?: unknown;
  online_status?: unknown;
  activity_level?: unknown;
  network_position?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
}

/** server 节点 → 桌面 CoverageGraphNode(snake→camel;未知 kind 兜底 endpoint,zone 白名单外丢弃)。 */
export function mapCoverageNode(raw: RawCoverageNode): CoverageGraphNode {
  const zone = str(raw.zone);
  return {
    key: str(raw.key),
    kind: isCoverageKind(raw.kind) ? raw.kind : "endpoint",
    label: str(raw.label),
    tested: raw.tested === true,
    inScope: raw.in_scope === true,
    assetId: num(raw.asset_id),
    companyId: num(raw.company_id),
    domain: str(raw.domain) || undefined,
    rootDomain: str(raw.root_domain) || undefined,
    ip: str(raw.ip) || undefined,
    url: str(raw.url) || undefined,
    port: num(raw.port),
    serviceType: str(raw.service_type) || undefined,
    appName: str(raw.app_name) || undefined,
    pageTitle: str(raw.page_title) || undefined,
    statusCode: num(raw.status_code),
    zone: (ZONES as string[]).includes(zone) ? (zone as CoverageGraphNode["zone"]) : undefined,
    zoneReason: str(raw.zone_reason) || undefined,
    segmentId: num(raw.segment_id),
    segmentLayer: str(raw.segment_layer) || undefined,
    segmentLabel: str(raw.segment_label) || undefined,
    viaPivotId: num(raw.via_pivot_id),
    pivotKind: str(raw.pivot_kind) || undefined,
    pivotStatus: str(raw.pivot_status) || undefined,
    accessKind: str(raw.access_kind) || undefined,
    accessPrivilege: str(raw.access_privilege) || undefined,
    detailKind: str(raw.detail_kind) || undefined,
    onlineStatus: (str(raw.online_status) || undefined) as CoverageGraphNode["onlineStatus"],
    activityLevel: (str(raw.activity_level) || undefined) as CoverageGraphNode["activityLevel"],
    networkPosition: str(raw.network_position) || undefined,
  };
}

/** server 边 → 桌面 CoverageGraphEdge(端点缺失丢弃,由调用方过滤)。 */
export function mapCoverageEdge(raw: { src?: unknown; dst?: unknown; rel?: unknown }): CoverageGraphEdge | null {
  const src = str(raw.src);
  const dst = str(raw.dst);
  if (!src || !dst) return null;
  const rel = str(raw.rel);
  return rel ? { src, dst, rel } : { src, dst };
}

/** 节点抽屉的关联引用一行(server CoverageAssetRefDTO camel 映射)。 */
export interface CoverageAssetRef {
  id: number;
  kind: string;
  state: string;
  summary: string;
  sourceTaskId?: string;
  inherited: boolean;
}

export interface CoverageAssetRefs {
  intents: CoverageAssetRef[];
  facts: CoverageAssetRef[];
  findings: CoverageAssetRef[];
}

interface RawRef {
  id?: unknown;
  kind?: unknown;
  state?: unknown;
  summary?: unknown;
  source_task_id?: unknown;
  inherited?: unknown;
}

function mapRef(raw: RawRef): CoverageAssetRef {
  return {
    id: num(raw.id) ?? 0,
    kind: str(raw.kind),
    state: str(raw.state),
    summary: str(raw.summary),
    sourceTaskId: raw.source_task_id != null && raw.source_task_id !== "" ? String(raw.source_task_id) : undefined,
    inherited: raw.inherited === true,
  };
}

function mapRefs(raw: { intents?: RawRef[]; facts?: RawRef[]; findings?: RawRef[] }): CoverageAssetRefs {
  return {
    intents: (raw.intents ?? []).map(mapRef),
    facts: (raw.facts ?? []).map(mapRef),
    findings: (raw.findings ?? []).map(mapRef),
  };
}

export type MappingState = "idle" | "starting" | "running" | "done" | "failed";

interface CoverageState {
  taskId: string | null;
  nodes: CoverageGraphNode[];
  edges: CoverageGraphEdge[];
  loading: boolean;
  error: string | null;
  /** 已折叠的 kind 分组键(parentKey::kind),groupAndCollapse 的折叠集合 */
  collapsed: Set<string>;
  /** 节点抽屉关联意图/事实/发现 */
  refs: CoverageAssetRefs | null;
  refsLoading: boolean;
  refsAssetId: number | null;
  /** 拓扑映射轮询状态:idle 未运行 / starting 启动中 / running 进行中 / done 完成 / failed 启动失败 */
  mappingState: MappingState;
  /** 进行中的拓扑映射会话(server status running 时带回) */
  conversationId: number | null;

  /** 进入任务:拉图并按阈值播种默认折叠;同任务重复调用只重拉数据(保留折叠状态) */
  load: (taskId: string) => Promise<void>;
  /** 以当前 taskId 重拉图 */
  refresh: () => Promise<void>;
  collapseGroup: (groupKey: string) => void;
  expandGroup: (groupKey: string) => void;
  toggleGroup: (groupKey: string) => void;
  expandAll: () => void;
  /** 节点抽屉数据:GET /tasks/{id}/asset-refs?asset_id=;失败静默为 null */
  loadAssetRefs: (assetId: number) => Promise<void>;
  /** POST /tasks/{id}/topology-mapping 后进入轮询,running:false 停止 */
  startTopologyMapping: () => Promise<void>;
  reset: () => void;
}

export const useCoverageStore = create<CoverageState>()((set, get) => {
  const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "请求失败");

  // 轮询代际:load/reset/新一轮 start 都会自增,旧循环发现代际不符即自行退出。
  let pollSeq = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  function stopPolling(): void {
    pollSeq++;
    if (pollTimer != null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  /** 单次状态查询:running → 下一轮;false → 终态停轮;失败 → 重试继续(server 短暂不可用不放弃)。 */
  function pollStatus(taskId: string, seq: number): void {
    void (async () => {
      try {
        const st = await api<{ running?: boolean; conversation_id?: number }>(
          `/api/tasks/${encodeURIComponent(taskId)}/topology-mapping/status`,
        );
        if (seq !== pollSeq || get().taskId !== taskId) return;
        if (st.running === true) {
          set({ mappingState: "running", conversationId: num(st.conversation_id) ?? get().conversationId });
          scheduleNext(taskId, seq);
        } else {
          // 终态(server 只给 running 布尔):仅当本轮确有运行中会话才记「已完成」;
          // 页面重载后恢复查询遇到 false 是「没有进行中的会话」,保持 idle 不误报完成
          set((s) => ({
            mappingState: s.mappingState === "running" || s.mappingState === "starting" ? "done" : s.mappingState,
            conversationId: null,
          }));
        }
      } catch {
        if (seq !== pollSeq || get().taskId !== taskId) return;
        scheduleNext(taskId, seq);
      }
    })();
  }

  function scheduleNext(taskId: string, seq: number): void {
    if (seq !== pollSeq) return;
    pollTimer = setTimeout(() => pollStatus(taskId, seq), MAPPING_POLL_MS);
  }

  /** 页面重载后恢复:status 为 running 则接续轮询,否则保持 idle。失败静默。 */
  function resumeMapping(taskId: string): void {
    const seq = ++pollSeq;
    pollStatus(taskId, seq);
  }

  return {
    taskId: null,
    nodes: [],
    edges: [],
    loading: false,
    error: null,
    collapsed: new Set<string>(),
    refs: null,
    refsLoading: false,
    refsAssetId: null,
    mappingState: "idle",
    conversationId: null,

    load: async (taskId) => {
      const switched = get().taskId !== taskId;
      stopPolling();
      if (switched) {
        set({
          taskId,
          nodes: [],
          edges: [],
          error: null,
          loading: true,
          collapsed: new Set<string>(),
          refs: null,
          refsLoading: false,
          refsAssetId: null,
          mappingState: "idle",
          conversationId: null,
        });
      } else {
        set({ loading: true, error: null });
      }
      try {
        const r = await api<{ nodes?: RawCoverageNode[]; edges?: Array<{ src?: unknown; dst?: unknown }> }>(
          `/api/tasks/${encodeURIComponent(taskId)}/coverage-graph`,
        );
        if (get().taskId !== taskId) return;
        const nodes = (r.nodes ?? []).map(mapCoverageNode);
        const edges = (r.edges ?? []).map(mapCoverageEdge).filter((e): e is CoverageGraphEdge => e !== null);
        // 切换任务/首次进入:按阈值播种大组默认折叠;同任务刷新保留用户折叠状态
        const collapsed = switched ? defaultCollapsed(nodes, edges, SEED_COLLAPSE_LIMIT) : get().collapsed;
        set({ nodes, edges, loading: false, error: null, collapsed });
        // 页面重载/重进 tab:恢复进行中的拓扑映射轮询
        resumeMapping(taskId);
      } catch (e) {
        if (get().taskId !== taskId) return;
        set({ loading: false, error: messageOf(e), nodes: [], edges: [] });
      }
    },

    refresh: async () => {
      const { taskId } = get();
      if (!taskId) return;
      await get().load(taskId);
    },

    collapseGroup: (groupKey) =>
      set((s) => {
        if (s.collapsed.has(groupKey)) return s;
        const next = new Set(s.collapsed);
        next.add(groupKey);
        return { collapsed: next };
      }),

    expandGroup: (groupKey) =>
      set((s) => {
        if (!s.collapsed.has(groupKey)) return s;
        const next = new Set(s.collapsed);
        next.delete(groupKey);
        return { collapsed: next };
      }),

    toggleGroup: (groupKey) =>
      set((s) => {
        const next = new Set(s.collapsed);
        if (next.has(groupKey)) next.delete(groupKey);
        else next.add(groupKey);
        return { collapsed: next };
      }),

    expandAll: () => set({ collapsed: new Set<string>() }),

    loadAssetRefs: async (assetId) => {
      const { taskId } = get();
      if (!taskId) return;
      set({ refsLoading: true, refsAssetId: assetId, refs: null });
      try {
        const r = await api<{ intents?: RawRef[]; facts?: RawRef[]; findings?: RawRef[] }>(
          `/api/tasks/${encodeURIComponent(taskId)}/asset-refs?asset_id=${encodeURIComponent(String(assetId))}`,
        );
        if (get().taskId !== taskId || get().refsAssetId !== assetId) return;
        set({ refs: mapRefs(r), refsLoading: false });
      } catch {
        // 关联引用是抽屉辅助区块:失败静默为空,不阻塞详情
        if (get().taskId !== taskId) return;
        set({ refs: null, refsLoading: false });
      }
    },

    startTopologyMapping: async () => {
      const { taskId } = get();
      if (!taskId) return;
      stopPolling();
      set({ mappingState: "starting", conversationId: null });
      try {
        const r = await api<{ status?: unknown; conversation_id?: unknown }>(
          `/api/tasks/${encodeURIComponent(taskId)}/topology-mapping`,
          { method: "POST" },
        );
        if (get().taskId !== taskId) return;
        set({ mappingState: "running", conversationId: num(r.conversation_id) ?? null });
        // 立即首查一次,再按 MAPPING_POLL_MS 间隔轮询至 running:false
        const seq = ++pollSeq;
        pollStatus(taskId, seq);
      } catch {
        if (get().taskId !== taskId) return;
        // 启动失败只进映射状态(error 字段留给图加载),文案由面板/toast 呈现
        set({ mappingState: "failed", conversationId: null });
      }
    },

    reset: () => {
      stopPolling();
      set({
        taskId: null,
        nodes: [],
        edges: [],
        loading: false,
        error: null,
        collapsed: new Set<string>(),
        refs: null,
        refsLoading: false,
        refsAssetId: null,
        mappingState: "idle",
        conversationId: null,
      });
    },
  };
});
