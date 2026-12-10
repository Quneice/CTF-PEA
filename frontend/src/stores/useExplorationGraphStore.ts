// stores/useExplorationGraphStore.ts — 探索链路图数据面(任务全图 + findings lineage 双数据源)。
// 契约(server/server.go 2857-2917 explorationGraph / 2586-2617 findingLineage,已 grep 核实):
// - GET /api/exploration/graph?task=<taskId> → {nodes: TaskNodeDTO[], edges: EdgeDTO[]}
//   (task 不存在时 server 给 200 空集,不算错误)
// - GET /api/exploration/findings/{id}/lineage → 同构 {nodes, edges}
//   (finding 无节点/无任务时 server 给 200 空集;404 = finding 不存在 → null)
// DTO 字段 snake_case:TaskNodeDTO{id, type, payload?, priority, state, origin, ts,
// source_task_id?, inherited?, delete_reason?};EdgeDTO{src, dst, rel}。
// mapXxx 做 snake→camel 与 type→kind 改名(桌面 lib/types.ts ExploreNode 钦定 kind)。
import { create } from "zustand";
import { api } from "../lib/api";
import { isExploreKind, isExploreRel } from "../lib/graphLayout";
import type { ExploreEdge, ExploreNode } from "../lib/types";

/** server TaskNodeDTO 的 snake_case 原始形状。 */
export interface RawTaskNode {
  id?: unknown;
  type?: unknown; // db Node.Kind,桌面版改名 kind
  payload?: unknown;
  priority?: unknown;
  state?: unknown;
  origin?: unknown;
  ts?: unknown;
  source_task_id?: unknown;
  inherited?: unknown;
  delete_reason?: unknown;
}

/** server EdgeDTO 的原始形状。 */
export interface RawEdge {
  src?: unknown;
  dst?: unknown;
  rel?: unknown;
}

/** 图数据(组件直接吃的 camelCase 形状)。 */
export interface ExplorationGraphData {
  nodes: ExploreNode[];
  edges: ExploreEdge[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** TaskNodeDTO → ExploreNode:type→kind 改名 + snake→camel;未知 kind 落 intent 兜底。 */
export function mapExploreNode(raw: RawTaskNode): ExploreNode {
  return {
    id: String(raw.id ?? ""),
    kind: isExploreKind(raw.type) ? raw.type : "intent",
    payload: str(raw.payload),
    priority: typeof raw.priority === "number" ? raw.priority : 0,
    state: str(raw.state),
    origin: str(raw.origin),
    ts: str(raw.ts),
    sourceTaskId: str(raw.source_task_id) || undefined,
    inherited: raw.inherited === true,
    deleteReason: str(raw.delete_reason) || undefined,
  };
}

/** EdgeDTO → ExploreEdge;未知 rel 落 derived_from 兜底(仅类型收敛,server 白名单内不会出现)。 */
export function mapExploreEdge(raw: RawEdge): ExploreEdge {
  return {
    src: str(raw.src),
    dst: str(raw.dst),
    rel: isExploreRel(raw.rel) ? raw.rel : "derived_from",
  };
}

/** 响应兼容:取 {nodes, edges} 包裹形态,缺键降级空数组。 */
function graphOf(resp: unknown): ExplorationGraphData {
  const obj = resp != null && typeof resp === "object" ? (resp as Record<string, unknown>) : {};
  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
  return {
    nodes: rawNodes.map((r) => mapExploreNode(r as RawTaskNode)),
    edges: rawEdges.map((r) => mapExploreEdge(r as RawEdge)),
  };
}

/** 渲染相关字段的签名:轮询拿到相同数据时跳过 setState,避免整图重建打断拖拽(上游 sigRef 语义)。 */
function graphSig(data: ExplorationGraphData): string {
  return JSON.stringify([
    data.nodes.map((n) => [n.id, n.kind, n.state, n.priority, n.payload, n.inherited]),
    data.edges.map((e) => [e.src, e.rel, e.dst]),
  ]);
}

type SetFn = (partial: Partial<ExplorationGraphState>) => void;
type GetFn = () => ExplorationGraphState;

/** 拉全图并写入状态;保留旧数据(上游 keep last good data),同签名跳过。 */
async function fetchGraph(set: SetFn, get: GetFn, taskId: string): Promise<void> {
  try {
    const data = graphOf(await api<unknown>(`/api/exploration/graph?task=${encodeURIComponent(taskId)}`));
    if (get().taskId !== taskId) return; // 期间已切换/关闭任务
    if (graphSig(data) !== graphSig({ nodes: get().nodes, edges: get().edges })) {
      set({ nodes: data.nodes, edges: data.edges, error: null });
    }
    set({ loading: false });
  } catch (e) {
    if (get().taskId !== taskId) return;
    set({ loading: false, error: e instanceof Error ? e.message : "加载探索链路失败" });
  }
}

interface ExplorationGraphState extends ExplorationGraphData {
  taskId: string | null;
  loading: boolean;
  /** 加载失败原因;旧数据保留时也会置错,由调用方决定展示 */
  error: string | null;
  /** 进入任务:切换任务清空旧数据;首次加载置 loading */
  load: (taskId: string) => Promise<void>;
  /** 以当前 taskId 重拉全图(轮询);无任务时为空操作 */
  refresh: () => Promise<void>;
  /**
   * findings lineage(供 Task 14 详情页复用):GET /exploration/findings/{id}/lineage。
   * 返回映射后的同构数据;不改动主图状态,失败(finding 不存在等)返回 null。
   */
  loadLineage: (findingId: string | number) => Promise<ExplorationGraphData | null>;
  clear: () => void;
}

export const useExplorationGraphStore = create<ExplorationGraphState>()((set, get) => ({
  taskId: null,
  nodes: [],
  edges: [],
  loading: false,
  error: null,

  load: async (taskId) => {
    if (get().taskId !== taskId) {
      // 切换任务:先清空旧数据,首次加载给 loading 态
      set({ taskId, nodes: [], edges: [], error: null, loading: true });
    } else {
      set({ taskId });
    }
    await fetchGraph(set, get, taskId);
  },

  refresh: async () => {
    const taskId = get().taskId;
    if (!taskId) return;
    await fetchGraph(set, get, taskId);
  },

  loadLineage: async (findingId) => {
    try {
      return graphOf(
        await api<unknown>(`/api/exploration/findings/${encodeURIComponent(String(findingId))}/lineage`),
      );
    } catch {
      return null;
    }
  },

  clear: () =>
    set({
      taskId: null,
      nodes: [],
      edges: [],
      loading: false,
      error: null,
    }),
}));
