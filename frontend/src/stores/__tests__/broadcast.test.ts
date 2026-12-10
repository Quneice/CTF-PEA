import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBroadcastStore } from "../useBroadcastStore";
import type { ExploreNode } from "../../lib/types";

function jsonResponse(status: number, body: unknown, contentType = "application/json"): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": contentType },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useBroadcastStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const NODES_PAYLOAD = {
  items: [
    {
      id: "n1",
      type: "goal",
      payload: '{"text":"拿下后台"}',
      priority: 3,
      state: "active",
      origin: "planner",
      ts: "2026-11-22T10:00:00Z",
    },
    {
      id: "n2",
      type: "fact",
      payload: '{"summary":"确认子域"}',
      priority: 0,
      state: "origin",
      origin: "system",
      ts: "2026-11-22T09:00:00Z",
    },
  ],
  total: 42,
  page: 2,
  size: 50,
  edges: [{ src: "n2", dst: "n1", rel: "yields" }],
  refs: { n9: { id: "n9", type: "intent", payload: "", priority: 0, state: "running", origin: "planner", ts: "" } },
  assets: { n1: [{ id: "a1", type: "subdomain", label: "admin.example.com" }] },
};

describe("useBroadcastStore.load(播报板请求拼装)", () => {
  it("默认参数:task/page/size,不带 kind/q/order", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...NODES_PAYLOAD, items: [], total: 0, edges: [], refs: {}, assets: {} }));
    await useBroadcastStore.getState().load({ taskId: "7" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toBe("/api/exploration/nodes?task=7&page=1&size=20");
  });

  it("分页/筛选/排序参数拼装(page,size,kinds→kind CSV,q 去空白,order=asc)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, NODES_PAYLOAD));
    await useBroadcastStore.getState().load({
      taskId: "7",
      page: 2,
      size: 50,
      kinds: ["goal", "finding"],
      q: " 后台 ",
      order: "asc",
    });
    const url = String(fetchMock.mock.calls[0][0]);
    // URLSearchParams 会把 CSV 逗号编码为 %2C(服务端 csvValues 解码后等价)
    expect(url).toBe(
      "/api/exploration/nodes?task=7&page=2&size=50&kind=goal%2Cfinding&q=%E5%90%8E%E5%8F%B0&order=asc",
    );
  });

  it("响应映射:节点 type→kind,edges/refs/assets 原样保留,total/page/size 回填", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, NODES_PAYLOAD));
    await useBroadcastStore.getState().load({ taskId: "7", page: 2, size: 50 });
    const s = useBroadcastStore.getState();
    const items: ExploreNode[] = s.items;
    expect(items).toHaveLength(2);
    expect(items[0].kind).toBe("goal"); // server 字段 type → 桌面 kind
    expect(items[0].payload).toBe('{"text":"拿下后台"}');
    expect(items[1].kind).toBe("fact");
    expect(s.edges).toEqual([{ src: "n2", dst: "n1", rel: "yields" }]);
    expect(s.refs.n9.kind).toBe("intent");
    expect(s.assets.n1[0].label).toBe("admin.example.com");
    expect(s.total).toBe(42);
    expect(s.page).toBe(2);
    expect(s.size).toBe(50);
    expect(s.taskId).toBe("7");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("轮询只带 taskId/page/size 时沿用当前 kinds/q/order(不重置筛选)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, NODES_PAYLOAD));
    const store = useBroadcastStore.getState();
    await store.load({ taskId: "7", page: 3, size: 50, kinds: ["goal"], q: "后台", order: "asc" });
    await store.load({ taskId: "7", page: 3, size: 50 });
    const url = String(fetchMock.mock.calls[1][0]);
    expect(url).toBe(
      "/api/exploration/nodes?task=7&page=3&size=50&kind=goal&q=%E5%90%8E%E5%8F%B0&order=asc",
    );
  });

  it("显式清空筛选(q=''/kinds=[])覆盖当前值;未指定的字段(size/order)沿用", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, NODES_PAYLOAD));
    const store = useBroadcastStore.getState();
    await store.load({ taskId: "7", kinds: ["goal"], q: "后台", order: "asc" });
    await store.load({ taskId: "7", page: 1, kinds: [], q: "" });
    const url = String(fetchMock.mock.calls[1][0]);
    // size=50 与 order=asc 未在第二次 load 里出现 → 沿用
    expect(url).toBe("/api/exploration/nodes?task=7&page=1&size=50&order=asc");
  });

  it("请求失败 → error 记录,保留上一次成功内容(轮询尽力而为)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, NODES_PAYLOAD));
    await useBroadcastStore.getState().load({ taskId: "7" });
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "boom", code: "http_500" }));
    await useBroadcastStore.getState().load({ taskId: "7", page: 1 });
    const s = useBroadcastStore.getState();
    expect(s.error).toBe("boom");
    expect(s.items).toHaveLength(2); // 上一次内容仍在
  });

  it("reset 清空查询态", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, NODES_PAYLOAD));
    await useBroadcastStore.getState().load({ taskId: "7" });
    useBroadcastStore.getState().reset();
    const s = useBroadcastStore.getState();
    expect(s.items).toEqual([]);
    expect(s.taskId).toBeNull();
    expect(s.total).toBe(0);
    expect(s.error).toBeNull();
  });
});
