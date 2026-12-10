import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TRAFFIC_AUTO_REFRESH_MS,
  TRAFFIC_SORT_STORAGE_KEY,
  trafficQueryParams,
  useTrafficStore,
} from "../useTrafficStore";

// server 契约(server/server.go + traffic/traffic.go):
// - GET /api/traffic?page&size&task_id&host&method&q&body&path&status&resp_min&resp_max&sort&order
//     → {enabled, proxy, count, total, page, size, exchanges:[{id,ts,host,method,url,status,content_type,resp_len}]}
// - GET /api/traffic/hosts?task_id= → {hosts:[{host,count}]}
// - GET /api/traffic/exchange?id=   → {req, resp}(行选中懒加载)
// - DELETE /api/traffic?host=       → {deleted}(host 子串删除)
// - DELETE /api/traffic/hosts       body {hosts:[...]}(精确批量)
// - DELETE /api/traffic/all         → {deleted, reclaimed}
// 排序白名单 ts/status/resp_len(traffic.sortColumns),偏好存 localStorage。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function exchangePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "t-1",
    ts: "2026-11-22T08:00:00Z",
    host: "demo.test",
    method: "GET",
    url: "http://demo.test/a?id=1",
    status: 200,
    content_type: "text/html",
    resp_len: 512,
    ...overrides,
  };
}

function trafficPayload(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    proxy: "127.0.0.1:8080",
    count: 2,
    total: 2,
    page: 0,
    size: 50,
    exchanges: [exchangePayload(), exchangePayload({ id: "t-2", status: 404, resp_len: 64 })],
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

// node 环境无 localStorage,沿 sortPreference.test.ts 约定 stub 一个内存实现
const storageMock = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
})();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", storageMock);
  storageMock.clear();
  fetchMock.mockReset();
  useTrafficStore.getState().reset();
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "DELETE") {
      if (url.endsWith("/api/traffic/all")) return Promise.resolve(jsonResponse(200, { deleted: 5, reclaimed: 4096 }));
      if (url.includes("/api/traffic/hosts")) return Promise.resolve(jsonResponse(200, { deleted: 2 }));
      return Promise.resolve(jsonResponse(200, { deleted: 3 }));
    }
    if (url.includes("/api/traffic/hosts")) return Promise.resolve(jsonResponse(200, { hosts: [{ host: "demo.test", count: 2 }] }));
    if (url.includes("/api/traffic/exchange")) {
      return Promise.resolve(jsonResponse(200, { req: "GET /a HTTP/1.1\nHost: demo.test\n", resp: "HTTP/1.1 200 OK\n\nok" }));
    }
    return Promise.resolve(jsonResponse(200, trafficPayload()));
  });
});

afterEach(() => {
  useTrafficStore.getState().stopAutoRefresh();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function listUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => /\/api\/traffic\?/.test(u));
}

describe("trafficQueryParams(筛选参数拼装)", () => {
  it("拼装分页/排序,空筛选项不进 query", () => {
    const qs = trafficQueryParams({
      taskId: null,
      page: 2,
      size: 50,
      filters: { host: "", method: "", q: "", body: "", path: "", status: "", respMin: "", respMax: "" },
      sort: { field: "ts", order: "desc" },
    });
    const params = new URLSearchParams(qs);
    expect(params.get("page")).toBe("2");
    expect(params.get("size")).toBe("50");
    expect(params.get("sort")).toBe("ts");
    expect(params.get("order")).toBe("desc");
    expect(params.get("task_id")).toBeNull();
    expect(params.get("host")).toBeNull();
    expect(params.get("resp_min")).toBeNull();
  });

  it("非空筛选与响应长度区间进 query,task_id 作用域携带", () => {
    const qs = trafficQueryParams({
      taskId: "7",
      page: 0,
      size: 25,
      filters: {
        host: " demo.test ",
        method: "POST",
        q: "login",
        body: "password",
        path: "/api",
        status: "4xx",
        respMin: " 100 ",
        respMax: " 9999 ",
      },
      sort: { field: "resp_len", order: "asc" },
    });
    const params = new URLSearchParams(qs);
    expect(params.get("task_id")).toBe("7");
    expect(params.get("host")).toBe("demo.test");
    expect(params.get("method")).toBe("POST");
    expect(params.get("q")).toBe("login");
    expect(params.get("body")).toBe("password");
    expect(params.get("path")).toBe("/api");
    expect(params.get("status")).toBe("4xx");
    expect(params.get("resp_min")).toBe("100");
    expect(params.get("resp_max")).toBe("9999");
  });

  it("非法响应长度输入不进 query", () => {
    const params = new URLSearchParams(
      trafficQueryParams({
        taskId: null,
        page: 0,
        size: 50,
        filters: { host: "", method: "", q: "", body: "", path: "", status: "", respMin: "abc", respMax: "" },
        sort: { field: "ts", order: "desc" },
      }),
    );
    expect(params.get("resp_min")).toBeNull();
  });
});

describe("useTrafficStore 列表加载与筛选", () => {
  it("load 拉列表 + hosts,snake_case 映射为 camelCase", async () => {
    await useTrafficStore.getState().load();
    const s = useTrafficStore.getState();
    expect(s.exchanges).toHaveLength(2);
    expect(s.exchanges[0]).toMatchObject({ id: "t-1", contentType: "text/html", respLen: 512 });
    expect(s.enabled).toBe(true);
    expect(s.proxy).toBe("127.0.0.1:8080");
    expect(s.total).toBe(2);
    expect(s.hosts).toEqual([{ host: "demo.test", count: 2 }]);
    expect(listUrls()[0]).toContain("page=0");
    expect(listUrls()[0]).toContain("size=50");
  });

  it("setFilter 写入筛选并回到第 1 页重新拉取", async () => {
    useTrafficStore.getState().setPage(3);
    fetchMock.mockClear();
    useTrafficStore.getState().setFilter({ host: "demo.test", q: "login" });
    const s = useTrafficStore.getState();
    expect(s.page).toBe(0);
    expect(s.filters.host).toBe("demo.test");
    await vi.waitFor(() => {
      expect(listUrls().some((u) => u.includes("host=demo.test") && u.includes("q=login") && u.includes("page=0"))).toBe(
        true,
      );
    });
  });

  it("applyScope 切换任务域:列表与 hosts 均带 task_id", async () => {
    await useTrafficStore.getState().applyScope("7");
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/api/traffic?") && u.includes("task_id=7"))).toBe(true);
    expect(urls.some((u) => u.includes("/api/traffic/hosts?") && u.includes("task_id=7"))).toBe(true);
    // 全局作用域不带 task_id
    fetchMock.mockClear();
    await useTrafficStore.getState().applyScope(null);
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes("task_id="))).toBe(true);
  });

  it("load 失败保留上次快照并置 error", async () => {
    await useTrafficStore.getState().load();
    fetchMock.mockRejectedValue(new Error("boom"));
    await useTrafficStore.getState().load();
    const s = useTrafficStore.getState();
    expect(s.exchanges).toHaveLength(2);
    expect(s.error).toContain("boom");
  });

  it("setSize 改页大小并回到第 1 页", async () => {
    useTrafficStore.getState().setPage(2);
    fetchMock.mockClear();
    useTrafficStore.getState().setSize(100);
    expect(useTrafficStore.getState().size).toBe(100);
    expect(useTrafficStore.getState().page).toBe(0);
  });
});

describe("排序偏好(localStorage)", () => {
  it("默认 ts desc;setSort 新列默认 desc 并写 localStorage", () => {
    expect(useTrafficStore.getState().sort).toEqual({ field: "ts", order: "desc" });
    useTrafficStore.getState().setSort("status");
    expect(useTrafficStore.getState().sort).toEqual({ field: "status", order: "desc" });
    expect(JSON.parse(localStorage.getItem(TRAFFIC_SORT_STORAGE_KEY)!)).toEqual({ field: "status", order: "desc" });
  });

  it("同列再点翻转方向", () => {
    useTrafficStore.getState().setSort("resp_len");
    useTrafficStore.getState().setSort("resp_len");
    expect(useTrafficStore.getState().sort).toEqual({ field: "resp_len", order: "asc" });
    useTrafficStore.getState().setSort("resp_len");
    expect(useTrafficStore.getState().sort).toEqual({ field: "resp_len", order: "desc" });
  });

  it("重启后从 localStorage 恢复偏好(损坏数据回退默认)", async () => {
    localStorage.setItem(TRAFFIC_SORT_STORAGE_KEY, JSON.stringify({ field: "status", order: "asc" }));
    vi.resetModules();
    const mod = await import("../useTrafficStore");
    expect(mod.useTrafficStore.getState().sort).toEqual({ field: "status", order: "asc" });
    localStorage.setItem(TRAFFIC_SORT_STORAGE_KEY, "{broken");
    vi.resetModules();
    const mod2 = await import("../useTrafficStore");
    expect(mod2.useTrafficStore.getState().sort).toEqual({ field: "ts", order: "desc" });
  });
});

describe("exchange 懒加载", () => {
  it("selectExchange 拉取原文并记录 detailId", async () => {
    await useTrafficStore.getState().selectExchange("t-9");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/traffic/exchange?id=t-9"))).toBe(true);
    const s = useTrafficStore.getState();
    expect(s.detailId).toBe("t-9");
    expect(s.detail).toEqual({ req: "GET /a HTTP/1.1\nHost: demo.test\n", resp: "HTTP/1.1 200 OK\n\nok" });
    expect(s.detailLoading).toBe(false);
  });

  it("快速切换行时过期响应不覆盖新详情", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const slow = url.includes("id=slow");
      return new Promise((resolve) => {
        setTimeout(() => resolve(jsonResponse(200, { req: slow ? "slow-req" : "fast-req", resp: "" })), slow ? 50 : 5);
      });
    });
    const first = useTrafficStore.getState().selectExchange("slow");
    const second = useTrafficStore.getState().selectExchange("fast");
    await second;
    expect(useTrafficStore.getState().detail?.req).toBe("fast-req");
    await first;
    // slow 迟到:不得覆盖 fast
    expect(useTrafficStore.getState().detail?.req).toBe("fast-req");
  });

  it("selectExchange(null) 清空详情", async () => {
    await useTrafficStore.getState().selectExchange("t-1");
    useTrafficStore.getState().clearDetail();
    expect(useTrafficStore.getState().detail).toBeNull();
    expect(useTrafficStore.getState().detailId).toBeNull();
  });

  it("加载失败置 detailError 且不残留旧详情", async () => {
    fetchMock.mockRejectedValue(new Error("404"));
    await useTrafficStore.getState().selectExchange("t-x");
    expect(useTrafficStore.getState().detail).toBeNull();
    expect(useTrafficStore.getState().detailError).toContain("404");
  });
});

describe("删除(host 子串/精确批量/清空)", () => {
  it("deleteHost 走 DELETE /api/traffic?host= 并重新拉列表", async () => {
    fetchMock.mockClear();
    const n = await useTrafficStore.getState().deleteHost("demo.test");
    expect(n).toBe(3);
    const methods = fetchMock.mock.calls.map((c) => (c[1]?.method ?? "GET"));
    expect(methods).toContain("DELETE");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/traffic?host=demo.test"))).toBe(true);
    // 删除成功后刷新列表
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/traffic?") && (c[1]?.method ?? "GET") === "GET")).toBe(
      true,
    );
  });

  it("deleteHosts 走 DELETE /api/traffic/hosts,body {hosts}", async () => {
    fetchMock.mockClear();
    const n = await useTrafficStore.getState().deleteHosts(["a.test", "b.test"]);
    expect(n).toBe(2);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/traffic/hosts"));
    expect(call).toBeTruthy();
    expect(call![1]?.method).toBe("DELETE");
    expect(JSON.parse(String(call![1]?.body))).toEqual({ hosts: ["a.test", "b.test"] });
  });

  it("deleteAll 走 DELETE /api/traffic/all,返回回收字节数", async () => {
    fetchMock.mockClear();
    const r = await useTrafficStore.getState().deleteAll();
    expect(r).toEqual({ deleted: 5, reclaimed: 4096 });
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/api/traffic/all"))).toBe(true);
  });

  it("删除失败返回 null 并置 deleteError,不刷新列表", async () => {
    fetchMock.mockClear();
    fetchMock.mockRejectedValue(new Error("traffic disabled"));
    const n = await useTrafficStore.getState().deleteHost("demo.test");
    expect(n).toBeNull();
    expect(useTrafficStore.getState().deleteError).toContain("traffic disabled");
    expect(fetchMock.mock.calls.filter((c) => (c[1]?.method ?? "GET") === "GET")).toHaveLength(0);
  });
});

describe("自动刷新(仅第 1 页)", () => {
  it("第 1 页每 5s 自动拉取,翻页后停止,回到第 1 页恢复", async () => {
    vi.useFakeTimers();
    useTrafficStore.getState().startAutoRefresh();
    expect(useTrafficStore.getState().polling).toBe(true);
    await useTrafficStore.getState().load();
    const initial = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(initial);
    // 翻到第 2 页:定时器仍在但不发请求
    useTrafficStore.getState().setPage(1);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS * 2);
    expect(fetchMock.mock.calls.filter((c) => /\/api\/traffic\?/.test(String(c[0])))).toHaveLength(0);
    // 回到第 1 页恢复自动刷新
    useTrafficStore.getState().setPage(0);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS);
    expect(fetchMock.mock.calls.filter((c) => /\/api\/traffic\?/.test(String(c[0]))).length).toBeGreaterThan(0);
    // 停止后不再拉取
    useTrafficStore.getState().stopAutoRefresh();
    expect(useTrafficStore.getState().polling).toBe(false);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS * 2);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it("startAutoRefresh 幂等,不叠加定时器", async () => {
    vi.useFakeTimers();
    useTrafficStore.getState().startAutoRefresh();
    useTrafficStore.getState().startAutoRefresh();
    await useTrafficStore.getState().load();
    const initial = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS);
    const perTick = fetchMock.mock.calls.length - initial;
    await vi.advanceTimersByTimeAsync(TRAFFIC_AUTO_REFRESH_MS);
    expect(fetchMock.mock.calls.length - initial - perTick).toBe(perTick);
  });
});
