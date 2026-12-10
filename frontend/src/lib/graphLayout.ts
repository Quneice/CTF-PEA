// lib/graphLayout.ts — 探索链路图的纯函数布局与配色语义(桌面版钦定布局,不抄上游最长路径分层)。
// 契约(lib/types.ts ExploreNode/ExploreEdge,已 grep 核实):
// - kind 八值:task|begin|goal|intent|fact|finding|hint|digest(上游字段 type,store 已改名为 kind)
// - rel 五值:spawns|derived_from|yields|proves|covers(db/constants.go RelSpawns..RelCovers)
// 语义对照 up:web/src/components/exploration-graph.tsx(配色/图标语义);
// 布局按任务书:按 kind 分层定 y,x 按 BFS 层内序——确定性纯函数,可直接测。
import type { ExploreEdge, ExploreKind, ExploreNode, ExploreRel } from "./types";

/** kind 全集(完备性测试锚定)。 */
export const EXPLORE_KINDS: ExploreKind[] = [
  "task",
  "begin",
  "goal",
  "intent",
  "fact",
  "finding",
  "hint",
  "digest",
];

/** rel 全集(完备性测试锚定)。 */
export const EXPLORE_RELS: ExploreRel[] = ["spawns", "derived_from", "yields", "proves", "covers"];

export function isExploreKind(v: unknown): v is ExploreKind {
  return typeof v === "string" && (EXPLORE_KINDS as string[]).includes(v);
}

export function isExploreRel(v: unknown): v is ExploreRel {
  return typeof v === "string" && (EXPLORE_RELS as string[]).includes(v);
}

/**
 * 展示用 kind:任务根是 origin 事实(db/constants.go StateOrigin —— 新任务播种
 * kind=fact + state=origin 作图源;begin 是 legacy 根),按上游语义渲染为「起点」;
 * 未知 kind 落 intent 兜底(上游 typeMeta ?? intent 同语义)。
 */
export function viewKind(n: { kind: string; state?: string }): ExploreKind {
  if (n.kind === "fact" && n.state === "origin") return "begin";
  return isExploreKind(n.kind) ? n.kind : "intent";
}

/**
 * kind 分层(y 坐标层号):根层 task/begin → goal → hint → intent → fact → finding → digest。
 * 语义:根衍生目标,提示喂给意图,意图产出事实,事实坐实漏洞,摘要归并末端。
 */
export const KIND_RANK: Record<ExploreKind, number> = {
  task: 0,
  begin: 0,
  goal: 1,
  hint: 2,
  intent: 3,
  fact: 4,
  finding: 5,
  digest: 6,
};

/** 层间列距 / 行距(px)。 */
export const COL_W = 320;
export const ROW_H = 120;

/** rel → 边色(上游 relColor 四色 + covers 补第五色:slate,结构归并边弱化)。 */
export const REL_COLOR: Record<ExploreRel, string> = {
  spawns: "#10b981",
  derived_from: "#6366f1",
  yields: "#f59e0b",
  proves: "#ef4444",
  covers: "#94a3b8",
};

/** rel → 中文边标签(上游 i18n 键的语义对照)。 */
export const REL_LABEL: Record<ExploreRel, string> = {
  spawns: "派生",
  derived_from: "源自",
  yields: "产出",
  proves: "证实",
  covers: "归并",
};

export interface KindMeta {
  label: string;
  /** MiniMap / 图例着色(上游 typeMeta hex)。 */
  hex: string;
}

/** kind → 中文标签 + 主色(上游 typeMeta 的 label/hex 语义对照)。 */
export const KIND_META: Record<ExploreKind, KindMeta> = {
  task: { label: "任务", hex: "#64748b" },
  begin: { label: "起点", hex: "#64748b" },
  goal: { label: "目标", hex: "#10b981" },
  intent: { label: "意图", hex: "#3b82f6" },
  fact: { label: "事实", hex: "#f59e0b" },
  finding: { label: "漏洞", hex: "#f43f5e" },
  hint: { label: "提示", hex: "#8b5cf6" },
  digest: { label: "摘要", hex: "#14b8a6" },
};

export interface GraphPosition {
  x: number;
  y: number;
}

export interface LayoutResult {
  /** 节点 id → 画布坐标;必含全部输入节点。 */
  positions: Map<string, GraphPosition>;
  /** 清洗后的边:去重(同 src+rel+dst)+ 丢弃端点越界的边。 */
  edges: ExploreEdge[];
}

/**
 * 确定性布局:y = kind 层号 × ROW_H;x = 同层内 BFS 访问序 × COL_W。
 * BFS 从无入边的根(输入序)出发沿边扩散;环/孤岛按输入序补在可达节点之后。
 */
export function layoutGraph(
  nodes: Array<Pick<ExploreNode, "id" | "kind"> & { state?: string }>,
  edges: ExploreEdge[],
): LayoutResult {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const idset = new Set(nodes.map((n) => n.id));

  // 边清洗:端点越界丢弃;src+rel+dst 去重(同构 lineage 与轮询全量会带回重复边)
  const seen = new Set<string>();
  const cleanEdges: ExploreEdge[] = [];
  for (const e of edges) {
    if (!idset.has(e.src) || !idset.has(e.dst)) continue;
    const key = `${e.src}|${e.rel}|${e.dst}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cleanEdges.push(e);
  }

  // BFS 访问序(层内 x 序的依据)
  const succ = new Map<string, string[]>();
  const indeg = new Map<string, number>([...idset].map((id) => [id, 0]));
  for (const e of cleanEdges) {
    const arr = succ.get(e.src);
    if (arr) arr.push(e.dst);
    else succ.set(e.src, [e.dst]);
    indeg.set(e.dst, (indeg.get(e.dst) ?? 0) + 1);
  }
  const visit: string[] = [];
  const visited = new Set<string>();
  const bfs = (seeds: string[]) => {
    const queue = [...seeds];
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      if (visited.has(u)) continue;
      visited.add(u);
      visit.push(u);
      for (const v of succ.get(u) ?? []) {
        if (!visited.has(v)) queue.push(v);
      }
    }
  };
  bfs([...idset].filter((id) => (indeg.get(id) ?? 0) === 0 && (succ.get(id)?.length ?? 0) > 0)); // 根:无入边且有出边
  bfs([...idset].filter((id) => !visited.has(id))); // 孤立根/环/孤岛兜底:输入序,排可达节点之后

  // 按 kind 分层;层内按 BFS 访问序排 x
  const byRank = new Map<number, string[]>();
  for (const id of visit) {
    const node = byId.get(id);
    if (!node) continue;
    const rank = KIND_RANK[viewKind(node)];
    const arr = byRank.get(rank);
    if (arr) arr.push(id);
    else byRank.set(rank, [id]);
  }

  const positions = new Map<string, GraphPosition>();
  for (const [rank, ids] of byRank) {
    ids.forEach((id, i) => positions.set(id, { x: i * COL_W, y: rank * ROW_H }));
  }
  return { positions, edges: cleanEdges };
}
