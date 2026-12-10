import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SYNC_PAGE_SIZE,
  useSyncStore,
  type SyncAssetType,
  type SyncDimension,
} from "../useSyncStore";

// server 契约(server/sync_scopesentry.go,已 grep 核实):
// - GET /api/sync/scopesentry/status → {exists,configured,enabled,reachable,url?,tools:[]}
// - POST /api/sync/scopesentry/datasource {url,api_key}(空串=仅建占位行)→ {id,enabled}
// - GET /api/sync/scopesentry/projects?page=&size=&search= → {projects:[{id,name,AssetCount,tag}],tag:{}}
// - GET /api/sync/scopesentry/tasks?page=&size=&search= → {tasks:[{id,name,progress,creatTime,endTime}]}
// - POST /api/sync/scopesentry/sync {dimension:'project'|'task',targets:[],asset_types:[],
//   create_company} → {synced:{subdomain,app,service,ip},companies,warnings,errors}
// 维度:project 用 ObjectID 过滤,task 用任务名;服务端分页(size=50,rows<50 即末页)。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

const STATUS_PAYLOAD = {
  exists: true,
  configured: true,
  enabled: true,
  reachable: true,
  url: "https://ss.example.com/mcp",
  tools: ["list_projects_data", "list_tasks", "list_assets", "get_project"],
};

function projectsPayload() {
  return {
    projects: [
      { id: "650a", name: "_example.com", AssetCount: 128, tag: "渗透测试" },
      { id: "650b", name: "testcorp", AssetCount: 12, tag: "" },
    ],
    tag: { 渗透测试: 1 },
  };
}

function tasksPayload() {
  return {
    tasks: [
      { id: "t1", name: "周常巡检", progress: 100, creatTime: "2026-11-01", endTime: "2026-11-20" },
      { id: "t2", name: "专项资产测绘", progress: 45 },
    ],
  };
}

/** 按 URL 分发 GET 载荷;POST/DELETE 走入参覆盖。 */
function mockRoutes(overrides: Record<string, () => Response> = {}) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const hit = overrides[`${method} ${url.split("?")[0]}`];
    if (hit) return hit();
    if (url.includes("/api/sync/scopesentry/status")) return jsonResponse(200, STATUS_PAYLOAD);
    if (url.includes("/api/sync/scopesentry/projects")) return jsonResponse(200, projectsPayload());
    if (url.includes("/api/sync/scopesentry/tasks")) return jsonResponse(200, tasksPayload());
    return jsonResponse(404, { error: "no route" });
  });
}

function resetStore() {
  useSyncStore.setState({
    status: null,
    statusLoading: false,
    statusError: null,
    dimension: "project" as SyncDimension,
    projects: [],
    tasks: [],
    tagCounts: {},
    listLoading: false,
    listError: null,
    search: "",
    page: 1,
    hasNext: false,
    selected: [],
    assetTypes: { subdomain: true, service: true, app: true } as Record<SyncAssetType, boolean>,
    createCompany: true,
    syncing: false,
    result: null,
    error: null,
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadStatus(数据源状态)", () => {
  it("GET /api/sync/scopesentry/status 并落状态", async () => {
    mockRoutes();
    await useSyncStore.getState().loadStatus();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sync/scopesentry/status");
    const s = useSyncStore.getState();
    expect(s.status).toMatchObject({ exists: true, configured: true, enabled: true, reachable: true });
    expect(s.status?.tools).toHaveLength(4);
    expect(s.statusLoading).toBe(false);
    expect(s.statusError).toBeNull();
  });

  it("失败 → statusError", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(500, { error: "boom" }));
    await useSyncStore.getState().loadStatus();
    expect(useSyncStore.getState().statusError).toBe("boom");
    expect(useSyncStore.getState().statusLoading).toBe(false);
  });
});

describe("saveDatasource(地址 + API Key 保存)", () => {
  it("POST datasource body {url, api_key} 后重拉状态", async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (method === "POST" && url.endsWith("/api/sync/scopesentry/datasource")) {
        return jsonResponse(200, { id: 3, enabled: true });
      }
      return jsonResponse(200, STATUS_PAYLOAD);
    });
    const ok = await useSyncStore.getState().saveDatasource(" https://ss.example.com/mcp ", "ssk_abc");
    expect(ok).toBe(true);
    expect(calls[0]).toBe("POST /api/sync/scopesentry/datasource");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sync/scopesentry/datasource");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ url: "https://ss.example.com/mcp", api_key: "ssk_abc" }));
    // 保存后重拉状态
    expect(calls.some((c) => c === "GET /api/sync/scopesentry/status")).toBe(true);
    expect(useSyncStore.getState().error).toBeNull();
  });

  it("空入参 = 仅创建占位数据源(空串 body)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { id: 3, enabled: false }));
    const ok = await useSyncStore.getState().saveDatasource("", "");
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({ url: "", api_key: "" }));
  });

  it("失败 → error 且返回 false", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(500, { error: "保存失败" }));
    const ok = await useSyncStore.getState().saveDatasource("http://x", "k");
    expect(ok).toBe(false);
    expect(useSyncStore.getState().error).toBe("保存失败");
  });
});

describe("loadList(项目/任务联动)", () => {
  it("项目维度:GET projects?page=1&size=50 并落 projects/tag", async () => {
    mockRoutes();
    useSyncStore.setState({ dimension: "project" });
    await useSyncStore.getState().loadList();
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/sync/scopesentry/projects?page=1&size=${SYNC_PAGE_SIZE}`);
    const s = useSyncStore.getState();
    expect(s.projects).toHaveLength(2);
    expect(s.projects[0]).toEqual({ id: "650a", name: "_example.com", assetCount: 128, tag: "渗透测试" });
    expect(s.tagCounts).toEqual({ 渗透测试: 1 });
    expect(s.listLoading).toBe(false);
    expect(s.hasNext).toBe(false);
  });

  it("任务维度:GET tasks?page=1&size=50", async () => {
    mockRoutes();
    useSyncStore.setState({ dimension: "task" });
    await useSyncStore.getState().loadList();
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/sync/scopesentry/tasks?page=1&size=${SYNC_PAGE_SIZE}`);
    expect(useSyncStore.getState().tasks[0]).toMatchObject({ id: "t1", name: "周常巡检", progress: 100 });
    expect(useSyncStore.getState().projects).toHaveLength(0);
  });

  it("search/page 拼进查询串;满页 → hasNext", async () => {
    const full = Array.from({ length: SYNC_PAGE_SIZE }, (_, i) => ({ id: `p${i}`, name: `项目${i}` }));
    fetchMock.mockImplementation(async () => jsonResponse(200, { projects: full, tag: {} }));
    useSyncStore.setState({ dimension: "project" });
    await useSyncStore.getState().loadList();
    expect(useSyncStore.getState().hasNext).toBe(true);

    useSyncStore.setState({ page: 2, search: "test" });
    await useSyncStore.getState().loadList();
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/sync/scopesentry/projects?page=2&size=${SYNC_PAGE_SIZE}&search=test`,
    );
  });

  it("setDimension 重置页码/选择并按新维度拉取", async () => {
    mockRoutes();
    useSyncStore.setState({
      dimension: "project",
      page: 3,
      search: "stale",
      selected: ["650a"],
      projects: [{ id: "650a", name: "旧项目", assetCount: 0 }],
    });
    useSyncStore.getState().setDimension("task");
    const s = useSyncStore.getState();
    expect(s.dimension).toBe("task");
    expect(s.page).toBe(1);
    expect(s.selected).toEqual([]);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/sync/scopesentry/tasks?page=1&size=${SYNC_PAGE_SIZE}`);
  });

  it("失败 → listError", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(502, { error: "数据源 ScopeSentry 不存在，请先创建" }));
    await useSyncStore.getState().loadList();
    expect(useSyncStore.getState().listError).toBe("数据源 ScopeSentry 不存在，请先创建");
    expect(useSyncStore.getState().listLoading).toBe(false);
  });

  it("慢的旧响应被丢弃(过期响应守卫:先翻页再回旧包)", async () => {
    let resolveSlow!: (v: Response) => void;
    const slow = new Promise<Response>((resolve) => (resolveSlow = resolve));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("page=1")) return slow; // 第 1 页响应挂起
      return jsonResponse(200, { projects: [{ id: "p2", name: "第二页项目" }], tag: {} });
    });
    useSyncStore.setState({ dimension: "project" });
    const first = useSyncStore.getState().loadList(); // page=1 慢
    await useSyncStore.getState().setPage(2); // page=2 快,先落地
    resolveSlow(jsonResponse(200, { projects: [{ id: "p1", name: "第一页项目" }], tag: {} }));
    await first;
    const s = useSyncStore.getState();
    expect(s.projects.map((p) => p.id)).toEqual(["p2"]); // 旧包(page=1)被丢弃,未覆盖新页
    expect(s.page).toBe(2);
    expect(s.listLoading).toBe(false);
  });
});

describe("选择与选项", () => {
  it("toggleSelect / toggleSelectAll / clearSelection 按当前维度行集合", () => {
    useSyncStore.setState({
      dimension: "project",
      projects: [
        { id: "650a", name: "a", assetCount: 0 },
        { id: "650b", name: "b", assetCount: 0 },
      ],
    });
    useSyncStore.getState().toggleSelect("650a");
    expect(useSyncStore.getState().selected).toEqual(["650a"]);
    useSyncStore.getState().toggleSelect("650a");
    expect(useSyncStore.getState().selected).toEqual([]);
    useSyncStore.getState().toggleSelectAll(true);
    expect(useSyncStore.getState().selected).toEqual(["650a", "650b"]);
    useSyncStore.getState().toggleSelectAll(false);
    expect(useSyncStore.getState().selected).toEqual([]);
  });

  it("toggleAssetType / setCreateCompany", () => {
    useSyncStore.getState().toggleAssetType("service", false);
    expect(useSyncStore.getState().assetTypes).toEqual({ subdomain: true, service: false, app: true });
    useSyncStore.getState().setCreateCompany(false);
    expect(useSyncStore.getState().createCompany).toBe(false);
  });
});

describe("runSync(按维度 + 资产类型勾选)", () => {
  it("项目维度:POST body {dimension,targets,asset_types,create_company}", async () => {
    mockRoutes({
      "POST /api/sync/scopesentry/sync": () =>
        jsonResponse(200, {
          synced: { subdomain: 128, app: 12, service: 30, ip: 9 },
          companies: ["Example Ltd"],
          warnings: [],
          errors: [],
        }),
    });
    useSyncStore.setState({
      dimension: "project",
      selected: ["650a", "650b"],
      assetTypes: { subdomain: true, service: false, app: true },
      createCompany: true,
    });
    const ok = await useSyncStore.getState().runSync();
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sync/scopesentry/sync");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({
        dimension: "project",
        targets: ["650a", "650b"],
        asset_types: ["subdomain", "app"],
        create_company: true,
      }),
    );
    const s = useSyncStore.getState();
    expect(s.result?.synced).toEqual({ subdomain: 128, app: 12, service: 30, ip: 9 });
    expect(s.result?.companies).toEqual(["Example Ltd"]);
    expect(s.syncing).toBe(false);
    expect(s.error).toBeNull();
  });

  it("任务维度:create_company 强制 false,targets 为任务名", async () => {
    mockRoutes({
      "POST /api/sync/scopesentry/sync": () =>
        jsonResponse(200, { synced: { subdomain: 1 }, companies: [], warnings: [], errors: [] }),
    });
    useSyncStore.setState({
      dimension: "task",
      selected: ["周常巡检"],
      assetTypes: { subdomain: true, service: true, app: true },
      createCompany: true, // 任务维度下不生效
    });
    await useSyncStore.getState().runSync();
    expect(initBody()).toMatchObject({ dimension: "task", targets: ["周常巡检"], create_company: false });
  });

  it("未选目标 → 不发请求,error 提示", async () => {
    mockRoutes();
    const ok = await useSyncStore.getState().runSync();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useSyncStore.getState().error).toContain("选择");
  });

  it("资产类型全不勾 → 不发请求", async () => {
    mockRoutes();
    useSyncStore.setState({
      selected: ["650a"],
      assetTypes: { subdomain: false, service: false, app: false },
    });
    const ok = await useSyncStore.getState().runSync();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useSyncStore.getState().error).toContain("资产类型");
  });

  it("同步失败 → error", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(502, { error: "list_assets 失败: timeout" }));
    useSyncStore.setState({ selected: ["650a"] });
    const ok = await useSyncStore.getState().runSync();
    expect(ok).toBe(false);
    expect(useSyncStore.getState().error).toBe("list_assets 失败: timeout");
    expect(useSyncStore.getState().syncing).toBe(false);
  });
});

/** 取最后一次 POST body(JSON)。 */
function initBody(): Record<string, unknown> {
  const posts = fetchMock.mock.calls.filter((c) => c[1]?.method === "POST");
  const post = posts[posts.length - 1];
  return JSON.parse(String(post?.[1]?.body ?? "{}")) as Record<string, unknown>;
}

describe("reset", () => {
  it("清空全部状态", async () => {
    mockRoutes();
    await useSyncStore.getState().loadStatus();
    useSyncStore.getState().reset();
    const s = useSyncStore.getState();
    expect(s.status).toBeNull();
    expect(s.projects).toEqual([]);
    expect(s.tasks).toEqual([]);
    expect(s.selected).toEqual([]);
    expect(s.result).toBeNull();
    expect(s.dimension).toBe("project");
  });
});
