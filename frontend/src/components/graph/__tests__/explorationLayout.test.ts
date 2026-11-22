import { describe, expect, it } from "vitest";
import {
  COL_W,
  EXPLORE_KINDS,
  EXPLORE_RELS,
  KIND_META,
  REL_COLOR,
  ROW_H,
  layoutGraph,
  viewKind,
} from "../../../lib/graphLayout";
import type { ExploreEdge, ExploreKind, ExploreNode, ExploreRel } from "../../../lib/types";

/** 造一个完整 ExploreNode(必填字段全给,避免测试里到处是断言噪音)。 */
function node(id: string, kind: ExploreKind, state = "open", payload = ""): ExploreNode {
  return { id, kind, state, payload, priority: 0, origin: "planner", ts: "2026-01-01T00:00:00Z" };
}

function edge(src: string, dst: string, rel: ExploreRel): ExploreEdge {
  return { src, dst, rel };
}

describe("viewKind", () => {
  it("fact+state=origin 映射为 begin(任务根是 origin 事实,db/constants.go)", () => {
    expect(viewKind({ kind: "fact", state: "origin" })).toBe("begin");
  });

  it("其余 fact 与全部 kind 原样透传", () => {
    expect(viewKind({ kind: "fact", state: "confirmed" })).toBe("fact");
    for (const k of EXPLORE_KINDS) {
      if (k === "begin") continue;
      expect(viewKind({ kind: k, state: "anything" })).toBe(k);
    }
  });
});

describe("layoutGraph —— 按 kind 分层 y 坐标", () => {
  it("不同 kind 落在各自层:y = rank*ROW_H,且 task/begin 在 goal 之上、finding 在 intent 之下、digest 最底", () => {
    const nodes = [
      node("t1", "task"),
      node("b1", "begin"),
      node("g1", "goal"),
      node("i1", "intent"),
      node("f1", "fact"),
      node("fd1", "finding"),
      node("d1", "digest"),
    ];
    const { positions } = layoutGraph(nodes, []);
    expect(positions.get("t1")?.y).toBe(0);
    expect(positions.get("b1")?.y).toBe(0); // task 与 begin 同为根层
    expect(positions.get("g1")?.y).toBeGreaterThan(positions.get("b1")?.y ?? 0);
    expect(positions.get("i1")?.y).toBeGreaterThan(positions.get("g1")?.y ?? 0);
    expect(positions.get("f1")?.y).toBeGreaterThan(positions.get("i1")?.y ?? 0);
    expect(positions.get("fd1")?.y).toBeGreaterThan(positions.get("f1")?.y ?? 0);
    expect(positions.get("d1")?.y).toBeGreaterThan(positions.get("fd1")?.y ?? 0);
    // 恰为整数倍层高(确定性)
    expect(positions.get("d1")?.y).toBe(6 * ROW_H);
  });

  it("hint 位于 intent 之上(hint 喂给 intent)", () => {
    const { positions } = layoutGraph([node("h1", "hint"), node("i1", "intent")], []);
    expect(positions.get("h1")?.y).toBeLessThan(positions.get("i1")?.y ?? 0);
  });
});

describe("layoutGraph —— x 按 BFS 层内序", () => {
  it("同层内按 BFS 访问序排 x(沿边可达序,而非输入序)", () => {
    // 输入故意把 i2 放在 i1 前面,但边序 goal→i1 在前
    const nodes = [node("i2", "intent"), node("i1", "intent"), node("g1", "goal"), node("b1", "begin", "origin")];
    const edges = [edge("b1", "g1", "spawns"), edge("g1", "i1", "spawns"), edge("g1", "i2", "spawns")];
    const { positions } = layoutGraph(nodes, edges);
    // begin/goal 各自独占一层;intent 层内 i1 先于 i2
    expect(positions.get("i1")?.x).toBe(0);
    expect(positions.get("i2")?.x).toBe(COL_W);
    expect(positions.get("b1")?.y).toBeLessThan(positions.get("g1")?.y ?? 0);
  });

  it("不可达节点按输入序补在同层尾部", () => {
    const nodes = [node("iso", "intent"), node("i1", "intent"), node("b1", "begin", "origin")];
    const edges = [edge("b1", "i1", "spawns")];
    const { positions } = layoutGraph(nodes, edges);
    expect(positions.get("i1")?.x).toBe(0);
    expect(positions.get("iso")?.x).toBe(COL_W);
  });
});

describe("layoutGraph —— 边去重与清洗", () => {
  it("相同 src+rel+dst 去重;不同 rel 的同节点对保留", () => {
    const nodes = [node("a", "goal"), node("b", "intent"), node("c", "finding")];
    const edges = [
      edge("a", "b", "spawns"),
      edge("a", "b", "spawns"),
      edge("b", "c", "yields"),
      edge("c", "a", "proves"),
    ];
    const { edges: out } = layoutGraph(nodes, edges);
    expect(out).toHaveLength(3);
    expect(out.filter((e) => e.src === "a" && e.dst === "b")).toHaveLength(1);
  });

  it("端点不在节点集的边丢弃", () => {
    const nodes = [node("a", "goal")];
    const { edges: out } = layoutGraph(nodes, [edge("a", "ghost", "spawns"), edge("ghost", "a", "covers")]);
    expect(out).toHaveLength(0);
  });

  it("空图返回空布局且不抛错", () => {
    const { positions, edges } = layoutGraph([], []);
    expect(positions.size).toBe(0);
    expect(edges).toHaveLength(0);
  });
});

describe("配色语义完备性", () => {
  it("5 种 rel 都有非空色且两两不同", () => {
    expect(EXPLORE_RELS).toHaveLength(5);
    const colors = EXPLORE_RELS.map((rel) => REL_COLOR[rel]);
    for (const c of colors) expect(c).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(new Set(colors).size).toBe(5);
  });

  it("8 种 kind 都有 label 与 hex(MiniMap 着色)", () => {
    expect(EXPLORE_KINDS).toHaveLength(8);
    for (const k of EXPLORE_KINDS) {
      expect(KIND_META[k].label).toBeTruthy();
      expect(KIND_META[k].hex).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});
