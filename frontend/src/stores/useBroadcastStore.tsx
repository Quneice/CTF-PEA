// stores/useBroadcastStore.tsx — 播报板数据(任务探索节点的时间序列分页)。
// GET /api/exploration/nodes?task=&page=&size=&kind=&q=&order=
//   (server 读单数 kind,CSV 逗号分隔;order 只有 asc 有意义,缺省即最新在前)
// 响应四元数据:items(本页节点)+ edges(触达本页的边)+ refs(页外邻居)+ assets(节点锚定资产)。
// 节点字段:server 走 type,桌面领域类型(lib/types ExploreNode)统一为 kind,入库时映射。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { ExploreEdge, ExploreNode } from "../lib/types";

/** 节点锚定资产(server FindingAssetDTO:id/type/label)。 */
export interface NodeAsset {
  id: string;
  type: string;
  label: string;
}

interface RawNode {
  id?: string;
  type?: string;
  payload?: string;
  priority?: number;
  state?: string;
  origin?: string;
  ts?: string;
  source_task_id?: string;
  inherited?: boolean;
  delete_reason?: string;
}

interface NodesPageResp {
  items?: RawNode[];
  total?: number;
  page?: number;
  size?: number;
  edges?: { src?: string; dst?: string; rel?: string }[];
  refs?: Record<string, RawNode>;
  assets?: Record<string, { id?: string; type?: string; label?: string }[]>;
}

export interface BroadcastQuery {
  taskId: string;
  page?: number;
  size?: number;
  kinds?: string[];
  q?: string;
  order?: "asc" | "desc";
}

interface BroadcastState {
  taskId: string | null;
  items: ExploreNode[];
  edges: ExploreEdge[];
  refs: Record<string, ExploreNode>;
  assets: Record<string, NodeAsset[]>;
  total: number;
  page: number;
  size: number;
  order: "asc" | "desc";
  kinds: string[];
  q: string;
  loading: boolean;
  error: string | null;
  /**
   * 拉取一页播报。省略的查询字段沿用 store 当前值(轮询场景:
   * 直播位 8s 轮询只带 taskId/page/size,不能把 kinds/q/order 重置回默认)。
   */
  load: (query: BroadcastQuery) => Promise<void>;
  reset: () => void;
}

function mapNode(n: RawNode): ExploreNode {
  return {
    id: n.id ?? "",
    kind: (n.type ?? "fact") as ExploreNode["kind"],
    payload: n.payload ?? "",
    priority: n.priority ?? 0,
    state: n.state ?? "",
    origin: n.origin ?? "",
    ts: n.ts ?? "",
    sourceTaskId: n.source_task_id,
    inherited: n.inherited,
    deleteReason: n.delete_reason,
  };
}

function mapNodes(refs: Record<string, RawNode> | undefined): Record<string, ExploreNode> {
  const out: Record<string, ExploreNode> = {};
  for (const [id, n] of Object.entries(refs ?? {})) out[id] = mapNode(n);
  return out;
}

function mapAssets(
  assets: NodesPageResp["assets"],
): Record<string, NodeAsset[]> {
  const out: Record<string, NodeAsset[]> = {};
  for (const [id, list] of Object.entries(assets ?? {})) {
    out[id] = (list ?? []).map((a) => ({ id: a.id ?? "", type: a.type ?? "", label: a.label ?? "" }));
  }
  return out;
}

export const useBroadcastStore = create<BroadcastState>()((set, get) => ({
  taskId: null,
  items: [],
  edges: [],
  refs: {},
  assets: {},
  total: 0,
  page: 1,
  size: 20,
  order: "desc",
  kinds: [],
  q: "",
  loading: false,
  error: null,

  load: async (query) => {
    const cur = get();
    const page = query.page ?? cur.page;
    const size = query.size ?? cur.size;
    const kinds = query.kinds ?? cur.kinds;
    const q = (query.q ?? cur.q).trim();
    const order = query.order ?? cur.order;
    const params = new URLSearchParams();
    params.set("task", query.taskId);
    params.set("page", String(page));
    params.set("size", String(size));
    if (kinds.length > 0) params.set("kind", kinds.join(","));
    if (q) params.set("q", q);
    if (order === "asc") params.set("order", "asc");
    set({ loading: true, taskId: query.taskId, page, size, kinds, q, order });
    try {
      const r = await api<NodesPageResp>(`/api/exploration/nodes?${params.toString()}`);
      set({
        items: (r.items ?? []).map(mapNode),
        edges: (r.edges ?? []).map((e) => ({
          src: e.src ?? "",
          dst: e.dst ?? "",
          rel: (e.rel ?? "yields") as ExploreEdge["rel"],
        })),
        refs: mapNodes(r.refs),
        assets: mapAssets(r.assets),
        total: r.total ?? 0,
        page: r.page ?? page,
        size: r.size ?? size,
        loading: false,
        error: null,
      });
    } catch (e) {
      // 轮询尽力而为:错误只记状态,保留上一次成功的播报内容
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  reset: () =>
    set({
      taskId: null,
      items: [],
      edges: [],
      refs: {},
      assets: {},
      total: 0,
      page: 1,
      size: 20,
      order: "desc",
      kinds: [],
      q: "",
      loading: false,
      error: null,
    }),
}));
