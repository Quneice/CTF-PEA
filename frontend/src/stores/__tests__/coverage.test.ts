import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { MAPPING_POLL_MS, useCoverageStore } from "../useCoverageStore";

// server 契约(server/server.go 2109/2131 路由 + server/task_asset_mapping.go,已 grep 核实):
// - GET /api/tasks/{id}/coverage-graph → {nodes[], edges[]};节点 snake_case
//   (in_scope/asset_id/company_id/root_domain/service_type/app_name/page_title/status_code/zone/zone_reason)
// - GET /api/tasks/{id}/asset-refs?asset_id= → {intents[],facts[],findings[]},每条
//   {id,kind,state,summary,source_task_id?,inherited?}
// - POST /api/tasks/{id}/topology-mapping → 202 {status:"accepted",agent_key,conversation_id}
// - GET /api/tasks/{id}/topology-mapping/status → {running:boolean, conversation_id?};
//   没有 state 字段,终态即 running:false(轮询在此停止;瞬时失败继续轮)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";
const fetchMock = vi.fn<typeof fetch>();

function calls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

function statusCalls(): string[] {
  return calls().filter((u) => u.endsWith("/topology-mapping/status"));
}

const SMALL_GRAPH = {
  nodes: [
    {
      key: "c:1",
      kind: "company",
      label: "ACME",
      tested: true,
      in_scope: true,
      company_id: 1,
    },
    {
      key: "r:example.com",
      kind: "root_domain",
      label: "example.com",
      tested: false,
      in_scope: true,
    },
    {
      key: "a:1",
      kind: "service",
      label: "example.com",
      tested: true,
      in_scope: true,
      asset_id: 11,
      domain: "example.com",
      port: 443,
      service_type: "mysql",
      page_title: "首页",
      status_code: 200,
      zone: "boundary",
      zone_reason: "存在可访问的域名、IP或URL暴露面",
    },
  ],
  edges: [
    { src: "r:example.com", dst: "c:1" },
    { src: "a:1", dst: "r:example.com" },
  ],
};

/** 13 个子域名挂在同一根域下 → 超过默认折叠阈值 12。 */
function bigGraph() {
  const nodes: unknown[] = [SMALL_GRAPH.nodes[0], SMALL_GRAPH.nodes[1]];
  const edges: unknown[] = [{ src: "r:example.com", dst: "c:1" }];
  for (let i = 0; i < 13; i++) {
    nodes.push({ key: `a:${i}`, kind: "subdomain", label: `s${i}.example.com`, tested: false, in_scope: true });
    edges.push({ src: `a:${i}`, dst: "r:example.com" });
  }
  return { nodes, edges };
}

/** 常规 mock:图 + status(running:false)。 */
function mockGraph(graph: unknown = SMALL_GRAPH, running = false) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/coverage-graph")) return Promise.resolve(jsonResponse(200, graph));
    if (url.endsWith("/topology-mapping/status")) return Promise.resolve(jsonResponse(200, { running }));
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useCoverageStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useCoverageStore(任务 coverage tab)", () => {
  it("load:coverage-graph snake_case 映射为桌面 camelCase", async () => {
    mockGraph();
    await useCoverageStore.getState().load("7");
    const s = useCoverageStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.loading).toBe(false);
    expect(s.nodes).toHaveLength(3);
    const svc = s.nodes[2];
    expect(svc.assetId).toBe(11);
    expect(svc.inScope).toBe(true);
    expect(svc.serviceType).toBe("mysql");
    expect(svc.pageTitle).toBe("首页");
    expect(svc.statusCode).toBe(200);
    expect(svc.zone).toBe("boundary");
    expect(svc.zoneReason).toContain("暴露面");
    expect(s.edges).toEqual([
      { src: "r:example.com", dst: "c:1" },
      { src: "a:1", dst: "r:example.com" },
    ]);
    expect(calls()[0]).toBe(`${BASE}/api/tasks/7/coverage-graph`);
  });

  it("load:超过阈值的 kind 组默认折叠,小分组不折叠", async () => {
    mockGraph(bigGraph());
    await useCoverageStore.getState().load("7");
    const s = useCoverageStore.getState();
    expect(s.collapsed.has("r:example.com::subdomain")).toBe(true);
    expect(s.collapsed.has("r:example.com::company")).toBe(false);
  });

  it("toggleGroup/expandAll:折叠集合不可变更新", async () => {
    mockGraph();
    await useCoverageStore.getState().load("7");
    useCoverageStore.getState().collapseGroup("r:example.com::company");
    expect(useCoverageStore.getState().collapsed.has("r:example.com::company")).toBe(true);
    useCoverageStore.getState().toggleGroup("r:example.com::company");
    expect(useCoverageStore.getState().collapsed.has("r:example.com::company")).toBe(false);
    useCoverageStore.getState().toggleGroup("r:example.com::company");
    expect(useCoverageStore.getState().collapsed.has("r:example.com::company")).toBe(true);
    useCoverageStore.getState().expandAll();
    expect(useCoverageStore.getState().collapsed.size).toBe(0);
  });

  it("load 失败:error 记录 server 文案,数据清空", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(503, { error: "asset store 未启用" })));
    await useCoverageStore.getState().load("7");
    const s = useCoverageStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBe("asset store 未启用");
    expect(s.nodes).toHaveLength(0);
  });

  it("loadAssetRefs:asset_id 查询参数 + snake_case 映射;失败静默为 null", async () => {
    mockGraph();
    await useCoverageStore.getState().load("7");
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/asset-refs?asset_id=11")) {
        return Promise.resolve(
          jsonResponse(200, {
            intents: [{ id: 21, kind: "intent", state: "doing", summary: "探测子域", source_task_id: 7, inherited: false }],
            facts: [{ id: 5, kind: "fact", state: "", summary: "443 开放" }],
            findings: [],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useCoverageStore.getState().loadAssetRefs(11);
    let s = useCoverageStore.getState();
    expect(s.refs?.intents[0]).toEqual({
      id: 21,
      kind: "intent",
      state: "doing",
      summary: "探测子域",
      sourceTaskId: "7",
      inherited: false,
    });
    expect(s.refs?.facts).toHaveLength(1);
    expect(s.refs?.findings).toHaveLength(0);

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "boom" })));
    await useCoverageStore.getState().loadAssetRefs(12);
    s = useCoverageStore.getState();
    expect(s.refs).toBeNull();
    expect(s.refsLoading).toBe(false);
  });
});

describe("useCoverageStore 拓扑映射轮询(fake timers)", () => {
  /**
   * fake timers 下先 load("7")(图 + status 端点;load 的恢复性首查按传入 running 走),
   * 返回 load 阶段累计的 status 调用数,后续断言以它为基线做相对计数。
   */
  async function loadWith(running: boolean): Promise<number> {
    let runningNow = running;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/coverage-graph")) return Promise.resolve(jsonResponse(200, SMALL_GRAPH));
      if (url.endsWith("/topology-mapping") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(202, { status: "accepted", agent_key: "asset_mapper", conversation_id: 42 }),
        );
      }
      if (url.endsWith("/topology-mapping/status")) {
        return Promise.resolve(
          jsonResponse(200, runningNow ? { running: true, conversation_id: 42 } : { running: false }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    vi.useFakeTimers();
    await useCoverageStore.getState().load("7");
    return statusCalls().length;
  }

  it("startTopologyMapping:POST 后轮询 status,running:false 即停止", async () => {
    let running = false;
    await loadWith(false);
    // 打开 running 开关,装载完成后再启动映射
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/coverage-graph")) return Promise.resolve(jsonResponse(200, SMALL_GRAPH));
      if (url.endsWith("/topology-mapping") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(202, { status: "accepted", agent_key: "asset_mapper", conversation_id: 42 }),
        );
      }
      if (url.endsWith("/topology-mapping/status")) {
        return Promise.resolve(
          jsonResponse(200, running ? { running: true, conversation_id: 42 } : { running: false }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    running = true;
    const baseline = statusCalls().length;

    const p = useCoverageStore.getState().startTopologyMapping();
    await vi.advanceTimersByTimeAsync(0);
    await p;
    // 启动即首查一次 status;此刻 running:true → 进入轮询
    expect(useCoverageStore.getState().mappingState).toBe("running");
    expect(useCoverageStore.getState().conversationId).toBe(42);
    expect(statusCalls().length).toBe(baseline + 1);

    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS);
    expect(statusCalls().length).toBe(baseline + 2);
    expect(useCoverageStore.getState().mappingState).toBe("running");

    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS);
    expect(statusCalls().length).toBe(baseline + 3);

    running = false;
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS);
    expect(useCoverageStore.getState().mappingState).toBe("done");
    expect(statusCalls().length).toBe(baseline + 4);

    // 终态后不再轮询
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS * 5);
    expect(statusCalls().length).toBe(baseline + 4);
    expect(useCoverageStore.getState().mappingState).toBe("done");
  });

  it("startTopologyMapping 失败:failed 终态且不轮询", async () => {
    await loadWith(false);
    const baseline = statusCalls().length;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).endsWith("/topology-mapping")) {
        return Promise.resolve(jsonResponse(503, { error: "网络拓扑梳理 Agent 未启用" }));
      }
      return Promise.reject(new TypeError("unexpected " + String(input)));
    });
    await useCoverageStore.getState().startTopologyMapping();
    expect(useCoverageStore.getState().mappingState).toBe("failed");
    expect(statusCalls().length).toBe(baseline);
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS * 3);
    expect(statusCalls().length).toBe(baseline);
  });

  it("status 瞬时失败:继续轮询不放弃", async () => {
    let fails = 2;
    await loadWith(false);
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/topology-mapping") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(202, { status: "accepted", agent_key: "asset_mapper", conversation_id: 9 }),
        );
      }
      if (url.endsWith("/topology-mapping/status")) {
        if (fails > 0) {
          fails--;
          return Promise.reject(new TypeError("network down"));
        }
        return Promise.resolve(jsonResponse(200, { running: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const p = useCoverageStore.getState().startTopologyMapping();
    await vi.advanceTimersByTimeAsync(0);
    await p;
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS * 5);
    expect(useCoverageStore.getState().mappingState).toBe("done");
  });

  it("reset:清空数据并停轮", async () => {
    await loadWith(true); // load 即恢复接续轮询(running:true)
    const baseline = statusCalls().length;
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS);
    expect(statusCalls().length).toBeGreaterThan(baseline);
    useCoverageStore.getState().reset();
    const afterReset = statusCalls().length;
    await vi.advanceTimersByTimeAsync(MAPPING_POLL_MS * 5);
    expect(statusCalls().length).toBe(afterReset);
    const s = useCoverageStore.getState();
    expect(s.nodes).toHaveLength(0);
    expect(s.taskId).toBeNull();
    expect(s.mappingState).toBe("idle");
    expect(s.conversationId).toBeNull();
  });
});

describe("useCoverageStore(内网资产模型)", () => {
  it("load:segment/pivot 节点与 rel 边映射", async () => {
    mockGraph({
      nodes: [
        {
          key: "s:1", kind: "segment", label: "生产区", tested: false, in_scope: true,
          zone: "internal", segment_id: 1, segment_layer: "internal", segment_label: "生产区",
        },
        {
          key: "p:1", kind: "pivot", label: "socks5 10.0.0.5", tested: false, in_scope: true,
          zone: "internal", pivot_kind: "socks5", pivot_status: "active",
        },
      ],
      edges: [{ src: "p:1", dst: "s:1", rel: "reaches" }],
    });
    await useCoverageStore.getState().load("9");
    const s = useCoverageStore.getState();
    expect(s.nodes[0].kind).toBe("segment");
    expect(s.nodes[0].segmentId).toBe(1);
    expect(s.nodes[0].segmentLayer).toBe("internal");
    expect(s.nodes[0].segmentLabel).toBe("生产区");
    expect(s.nodes[1].kind).toBe("pivot");
    expect(s.nodes[1].pivotKind).toBe("socks5");
    expect(s.nodes[1].pivotStatus).toBe("active");
    expect(s.edges).toEqual([{ src: "p:1", dst: "s:1", rel: "reaches" }]);
  });
});
