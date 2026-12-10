import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useExplorationGraphStore } from "../useExplorationGraphStore";

// 契约(server/server.go 2857-2917 explorationGraph / 2586 findingLineage,已 grep 核实):
// - GET /api/exploration/graph?task=<id> → {nodes: TaskNodeDTO[], edges: EdgeDTO[]}
//   TaskNodeDTO: {id, type, payload?, priority, state, origin, ts, source_task_id?, inherited?, delete_reason?}
// - GET /api/exploration/findings/{id}/lineage → 同构 {nodes, edges}(finding 无节点/任务时给空集)
// store mapXxx 负责 snake→camel 与 type→kind 改名(桌面类型 lib/types.ts ExploreNode)。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useExplorationGraphStore.getState().clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** server 原始 snake_case 形状(TaskNodeDTO)。 */
const rawNode = {
  id: "11",
  type: "fact",
  payload: '{"summary":"根事实"}',
  priority: 3,
  state: "origin",
  origin: "seed",
  ts: "2026-11-22T10:00:00Z",
  source_task_id: "7",
  inherited: true,
  delete_reason: "已被折叠",
};

const rawIntent = {
  id: "12",
  type: "intent",
  payload: '{"summary":"探测子域"}',
  priority: 8,
  state: "running",
  origin: "planner",
  ts: "2026-11-22T10:01:00Z",
};

function mockGraph(body: unknown): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/exploration/graph")) return Promise.resolve(jsonResponse(200, body));
    return Promise.resolve(jsonResponse(404, { error: "not found" }));
  });
}

describe("load —— graph 数据映射 camelCase", () => {
  it("type→kind、source_task_id→sourceTaskId、delete_reason→deleteReason;边原样保留", async () => {
    mockGraph({ nodes: [rawNode, rawIntent], edges: [{ src: "11", dst: "12", rel: "spawns" }] });
    await useExplorationGraphStore.getState().load("9");

    const s = useExplorationGraphStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.nodes).toHaveLength(2);
    expect(s.nodes[0]).toEqual({
      id: "11",
      kind: "fact",
      payload: '{"summary":"根事实"}',
      priority: 3,
      state: "origin",
      origin: "seed",
      ts: "2026-11-22T10:00:00Z",
      sourceTaskId: "7",
      inherited: true,
      deleteReason: "已被折叠",
    });
    expect(s.nodes[1]).toMatchObject({ id: "12", kind: "intent", inherited: false });
    expect(s.edges).toEqual([{ src: "11", dst: "12", rel: "spawns" }]);
  });

  it("缺省字段给安全默认值;未知 kind 落 intent 兜底", async () => {
    mockGraph({
      nodes: [{ id: "1", type: "mystery", state: "x" }, { id: "2", type: "goal" }],
      edges: [{ src: "1", dst: "2", rel: "weird-rel" }],
    });
    await useExplorationGraphStore.getState().load("9");
    const s = useExplorationGraphStore.getState();
    expect(s.nodes[0]).toMatchObject({ kind: "intent", payload: "", priority: 0, inherited: false });
    expect(s.nodes[1]).toMatchObject({ kind: "goal" });
    expect(s.edges).toEqual([{ src: "1", dst: "2", rel: "derived_from" }]);
  });

  it("响应缺 nodes/edges 键时降级为空数组", async () => {
    mockGraph({});
    await useExplorationGraphStore.getState().load("9");
    expect(useExplorationGraphStore.getState().nodes).toEqual([]);
    expect(useExplorationGraphStore.getState().edges).toEqual([]);
  });

  it("请求失败置 error 且不抛出;数据保持空", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "boom" })));
    await useExplorationGraphStore.getState().load("9");
    const s = useExplorationGraphStore.getState();
    expect(s.error).toBe("boom");
    expect(s.loading).toBe(false);
    expect(s.nodes).toEqual([]);
  });

  it("切换任务清空旧数据;同任务刷新保留数据", async () => {
    // 任务 9 有一个意图节点;任务 10 返回空图(server 对未知任务给 200 空集)
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("task=9") ? { nodes: [rawIntent], edges: [] } : { nodes: [], edges: [] };
      return Promise.resolve(jsonResponse(200, body));
    });
    await useExplorationGraphStore.getState().load("9");
    expect(useExplorationGraphStore.getState().nodes).toHaveLength(1);

    await useExplorationGraphStore.getState().refresh();
    expect(useExplorationGraphStore.getState().nodes).toHaveLength(1); // 同任务:保留

    await useExplorationGraphStore.getState().load("10");
    expect(useExplorationGraphStore.getState().taskId).toBe("10");
    expect(useExplorationGraphStore.getState().nodes).toEqual([]); // 新任务的空图,旧任务数据不残留
  });
});

describe("loadLineage —— findings lineage 同构数据源", () => {
  it("GET /api/exploration/findings/{id}/lineage 并映射 camelCase,返回数据", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/exploration/findings/42/lineage")) {
        return Promise.resolve(
          jsonResponse(200, {
            nodes: [rawNode, { ...rawIntent, id: "13" }],
            edges: [{ src: "11", dst: "13", rel: "derived_from" }],
          }),
        );
      }
      return Promise.resolve(jsonResponse(404, { error: "not found" }));
    });
    const result = await useExplorationGraphStore.getState().loadLineage("42");
    expect(result).not.toBeNull();
    expect(result?.nodes.map((n) => n.id)).toEqual(["11", "13"]);
    expect(result?.nodes[0].kind).toBe("fact");
    expect(result?.nodes[0].sourceTaskId).toBe("7");
    expect(result?.edges).toEqual([{ src: "11", dst: "13", rel: "derived_from" }]);
  });

  it("loadLineage 不改动主图状态(供 Task 14 独立取数)", async () => {
    mockGraph({ nodes: [rawIntent], edges: [] });
    await useExplorationGraphStore.getState().load("9");
    const before = useExplorationGraphStore.getState();

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(404, { error: "no lineage" })));
    const result = await useExplorationGraphStore.getState().loadLineage("42");
    expect(result).toBeNull(); // 失败返回 null
    const after = useExplorationGraphStore.getState();
    expect(after.nodes).toEqual(before.nodes); // 主图不受影响
    expect(after.error).toBeNull();
  });
});
