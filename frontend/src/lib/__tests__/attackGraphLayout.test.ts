import { describe, expect, it } from "vitest";
import { ATTACK_COL_W, ATTACK_ROW_H, layoutAttackGraph } from "../attackGraphLayout";
import type { AttackGraphEdge, AttackGraphNode } from "../attackGraphTypes";

function node(id: string, kind: AttackGraphNode["kind"]): AttackGraphNode {
  return { id, kind, label: id };
}

describe("layoutAttackGraph", () => {
  it("按 BFS 深度从左到右分层", () => {
    const nodes = [
      node("external", "external"),
      node("asset:1", "asset"),
      node("pivot:1", "pivot"),
      node("segment:1", "segment"),
    ];
    const edges: AttackGraphEdge[] = [
      { src: "external", dst: "asset:1", rel: "entry" },
      { src: "asset:1", dst: "pivot:1", rel: "via" },
      { src: "pivot:1", dst: "segment:1", rel: "reaches" },
    ];
    const { positions } = layoutAttackGraph(nodes, edges);
    expect(positions.get("external")?.x).toBe(0);
    expect(positions.get("asset:1")?.x).toBe(ATTACK_COL_W);
    expect(positions.get("pivot:1")?.x).toBe(2 * ATTACK_COL_W);
    expect(positions.get("segment:1")?.x).toBe(3 * ATTACK_COL_W);
    expect(positions.get("segment:1")?.y).toBe(0);
  });

  it("同层多节点按输入序纵向排布", () => {
    const nodes = [node("asset:1", "asset"), node("asset:2", "asset")];
    const { positions } = layoutAttackGraph(nodes, []);
    expect(positions.get("asset:1")).toEqual({ x: 0, y: 0 });
    expect(positions.get("asset:2")).toEqual({ x: 0, y: ATTACK_ROW_H });
  });

  it("网段包含→主机→下一跳 链路连续分层", () => {
    const nodes = [
      node("external", "external"),
      node("asset:1", "asset"),
      node("pivot:1", "pivot"),
      node("segment:1", "segment"),
      node("asset:2", "asset"),
      node("pivot:2", "pivot"),
    ];
    const edges: AttackGraphEdge[] = [
      { src: "external", dst: "asset:1", rel: "entry" },
      { src: "asset:1", dst: "pivot:1", rel: "via" },
      { src: "pivot:1", dst: "segment:1", rel: "reaches" },
      { src: "segment:1", dst: "asset:2", rel: "contains" },
      { src: "asset:2", dst: "pivot:2", rel: "via" },
    ];
    const { positions, edges: clean } = layoutAttackGraph(nodes, edges);
    expect(clean.find((e) => e.rel === "contains")?.dst).toBe("asset:2");
    expect(positions.get("asset:2")?.x).toBe(4 * ATTACK_COL_W);
    expect(positions.get("pivot:2")?.x).toBe(5 * ATTACK_COL_W);
  });

  it("去重边并丢弃端点不存在的边", () => {
    const nodes = [node("asset:1", "asset"), node("pivot:1", "pivot")];
    const edges: AttackGraphEdge[] = [
      { src: "asset:1", dst: "pivot:1", rel: "via" },
      { src: "asset:1", dst: "pivot:1", rel: "via" },
      { src: "asset:1", dst: "missing", rel: "reaches" },
    ];
    const { edges: clean } = layoutAttackGraph(nodes, edges);
    expect(clean).toHaveLength(1);
  });
});
