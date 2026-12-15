// lib/attackGraphLayout.ts — 攻击路径图确定性布局(左→右按 BFS 深度分层)。
// 不做力导向:同一份数据每次刷新位置稳定,用户拖拽位置由画布保留。

import type { AttackGraphEdge, AttackGraphNode } from "./attackGraphTypes";

export const ATTACK_COL_W = 300;
export const ATTACK_ROW_H = 112;

export interface AttackGraphPosition {
  x: number;
  y: number;
}

export interface AttackGraphLayout {
  positions: Map<string, AttackGraphPosition>;
  edges: AttackGraphEdge[];
}

/** 边去重 + 丢弃端点不存在的边;节点顺序保持 API 的 id 序,保证布局确定性。 */
export function layoutAttackGraph(
  nodes: AttackGraphNode[],
  edges: AttackGraphEdge[],
): AttackGraphLayout {
  const ids = new Set(nodes.map((n) => n.id));
  const seen = new Set<string>();
  const clean: AttackGraphEdge[] = [];
  for (const e of edges) {
    if (!ids.has(e.src) || !ids.has(e.dst) || e.src === e.dst) continue;
    const key = `${e.src}|${e.rel}|${e.dst}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(e);
  }

  const succ = new Map<string, string[]>();
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (const e of clean) {
    const arr = succ.get(e.src);
    if (arr) arr.push(e.dst);
    else succ.set(e.src, [e.dst]);
    indeg.set(e.dst, (indeg.get(e.dst) ?? 0) + 1);
  }

  const depth = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((indeg.get(n.id) ?? 0) === 0) {
      depth.set(n.id, 0);
      queue.push(n.id);
    }
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi]!;
    const d = depth.get(u) ?? 0;
    for (const v of succ.get(u) ?? []) {
      if (!depth.has(v)) {
        depth.set(v, d + 1);
        queue.push(v);
      }
    }
  }
  // 环或断链:未访问节点从第 0 层补入,仍保证每个输入节点有坐标。
  for (const n of nodes) {
    if (!depth.has(n.id)) {
      depth.set(n.id, 0);
      queue.push(n.id);
    }
  }

  const byDepth = new Map<number, string[]>();
  for (const id of queue) {
    const d = depth.get(id) ?? 0;
    const arr = byDepth.get(d);
    if (arr) arr.push(id);
    else byDepth.set(d, [id]);
  }
  const positions = new Map<string, AttackGraphPosition>();
  for (const [d, idsAtDepth] of byDepth) {
    idsAtDepth.forEach((id, i) => {
      positions.set(id, { x: d * ATTACK_COL_W, y: i * ATTACK_ROW_H });
    });
  }
  return { positions, edges: clean };
}
