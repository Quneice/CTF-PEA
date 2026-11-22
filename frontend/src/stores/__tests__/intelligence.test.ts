import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIntelligenceStore, type IntelligenceSource } from "../useIntelligenceStore";

// server 契约(server/server.go 路由注册 + server/intelligence.go):
// - GET    /api/tasks/{id}/intelligence?kind=&status=&q=&limit=&offset=  → IntelligencePage{items,total,counts,enabled,credential_agent_enabled,credential_traffic_binding}
// - GET    /api/assets/{id}/intelligence?…                               → 同形(scope=assets,路径切换)
// - GET    …/intelligence/{intelID}                                      → Intelligence(单条,含 inherited)
// - PATCH  /api/tasks/{id}/intelligence/{intelID}  body {status}         → {updated:true}(仅 task 域注册)
// - POST   /api/tasks/{id}/intelligence/{intelID}/credentials/retry      → 202 {queued:true}(仅 task 域注册)
// - GET    …/intelligence/{intelID}/traffic/{trafficID}                  → {reference,req,resp,unavailable}(双域)
// IntelligenceItem 映射:asset_ids→assetIds、source_session→sourceSession、credentials 内 snake→camel。
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function rawItem(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    task_id: 7,
    node_id: 30,
    kind: "credential",
    title: `后台登录口令 ${id}`,
    content: '{"accounts":[{"username":"admin"}]}',
    evidence: "来自 /admin/login 的响应包片段",
    confidence: "observed",
    status: "unverified",
    asset_ids: [3, 9],
    worker: "worker-1",
    created_at: "2026-11-21T08:00:00Z",
    updated_at: "2026-11-21T09:00:00Z",
    inherited: false,
    source_session: "intent:12",
    credentials: {
      state: "ready",
      method: "agent",
      accounts: [{ label: "后台", username: "admin", password: "p@ss" }],
      traffic: [
        { id: "t-1", url: "http://demo.test/admin/login", method: "POST", status: 302, side: "request", excerpt: "POST /admin/login", accounts: [0] },
      ],
      traffic_state: "ready",
      input_tokens: 100,
      output_tokens: 40,
    },
    ...overrides,
  };
}

function rawPage(items: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    items,
    total: items.length,
    counts: { credential: items.length, lead: 2, sensitive_data: 1 },
    enabled: true,
    credential_agent_enabled: true,
    credential_traffic_binding: true,
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useIntelligenceStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 从 mock 调用里解析 query 参数(顺序无关断言)。 */
function lastQuery(): URLSearchParams {
  const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  const url = String(last?.[0]);
  return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

function lastPath(): string {
  const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  const url = String(last?.[0]);
  return url.split("?")[0];
}

describe("useIntelligenceStore(任务/资产情报,参数化端点)", () => {
  it("task 源 setSource → GET /api/tasks/7/intelligence,响应映射 camelCase", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    expect(lastPath()).toBe("/api/tasks/7/intelligence");
    const q = lastQuery();
    expect(q.get("limit")).toBe("25");
    expect(q.get("offset")).toBe("0");

    const s = useIntelligenceStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.source).toEqual({ type: "task", id: 7 });
    expect(s.total).toBe(1);
    expect(s.counts).toEqual({ credential: 1, lead: 2, sensitive_data: 1 });
    expect(s.enabled).toBe(true);
    expect(s.credentialAgentEnabled).toBe(true);
    expect(s.credentialTrafficBinding).toBe(true);
    const item = s.items[0];
    expect(item.assetIds).toEqual([3, 9]);
    expect(item.sourceSession).toBe("intent:12");
    expect(item.credentials?.trafficState).toBe("ready");
    expect(item.credentials?.accounts?.[0]).toMatchObject({ username: "admin", password: "p@ss" });
    expect(item.credentials?.traffic?.[0]).toMatchObject({ id: "t-1", status: 302 });
    expect(item.credentials?.inputTokens).toBe(100);
  });

  it("kind 筛选:setKindFilter('credential') 重置页码并携带 kind 参数", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    const store = useIntelligenceStore.getState();
    await store.setSource({ type: "task", id: 7 });
    useIntelligenceStore.setState({ page: 3 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setKindFilter("credential");
    expect(lastPath()).toBe("/api/tasks/7/intelligence");
    const q = lastQuery();
    expect(q.get("kind")).toBe("credential");
    expect(q.get("offset")).toBe("0");
    expect(useIntelligenceStore.getState().kindFilter).toBe("credential");
    expect(useIntelligenceStore.getState().page).toBe(1);
  });

  it("status 筛选与搜索词进 query(status=/q=)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setStatusFilter("verified");
    await useIntelligenceStore.getState().setQuery("后台");
    const q = lastQuery();
    expect(q.get("status")).toBe("verified");
    expect(q.get("q")).toBe("后台");
    // 空 filter 不进 URL
    expect(q.get("kind")).toBeNull();
  });

  it("setPage(2) → offset=25", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setPage(2);
    expect(lastQuery().get("offset")).toBe("25");
    expect(lastQuery().get("limit")).toBe("25");
  });

  it("asset 源:端点切换为 /api/assets/3/intelligence(Task 17 资产库复用)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(5, { task_id: 2, source_session: "" })])));
    await useIntelligenceStore.getState().setSource({ type: "asset", id: 3 });
    expect(lastPath()).toBe("/api/assets/3/intelligence");
    expect(useIntelligenceStore.getState().source).toEqual({ type: "asset", id: 3 });
    expect(useIntelligenceStore.getState().items[0].taskId).toBe(2);
  });

  it("loadDetail:GET …/intelligence/12(路径随 source 切换)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, rawItem(12)));
    await useIntelligenceStore.getState().loadDetail(12);
    expect(lastPath()).toBe("/api/tasks/7/intelligence/12");
    expect(useIntelligenceStore.getState().detail?.id).toBe(12);

    fetchMock.mockClear();
    await useIntelligenceStore.getState().setSource({ type: "asset", id: 3 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, rawItem(12)));
    await useIntelligenceStore.getState().loadDetail(12);
    expect(lastPath()).toBe("/api/assets/3/intelligence/12");
  });

  it("updateStatus:PATCH /api/tasks/7/intelligence/12 body {status},成功回写 items/detail", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("/api/tasks/7/intelligence/12");
      expect(init?.method).toBe("PATCH");
      expect(JSON.parse(String(init?.body))).toEqual({ status: "verified" });
      return Promise.resolve(jsonResponse(200, { updated: true }));
    });
    const ok = await useIntelligenceStore.getState().updateStatus(12, "verified");
    expect(ok).toBe(true);
    expect(useIntelligenceStore.getState().items[0].status).toBe("verified");
    expect(useIntelligenceStore.getState().mutateError).toBeNull();
  });

  it("updateStatus 失败 → mutateError,返回 false", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "类别或状态无效", code: "http_400" }));
    const ok = await useIntelligenceStore.getState().updateStatus(12, "verified");
    expect(ok).toBe(false);
    expect(useIntelligenceStore.getState().mutateError).toContain("类别或状态无效");
  });

  it("asset 源 updateStatus 直接拒绝(不发请求;server 无资产域 PATCH 端点)", async () => {
    await useIntelligenceStore.getState().setSource({ type: "asset", id: 3 });
    fetchMock.mockClear();
    const ok = await useIntelligenceStore.getState().updateStatus(12, "verified");
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useIntelligenceStore.getState().mutateError).toContain("资产");
  });

  it("retryCredentials:POST …/credentials/retry → 202 {queued:true} → true", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("/api/tasks/7/intelligence/12/credentials/retry");
      expect(init?.method).toBe("POST");
      return Promise.resolve(jsonResponse(202, { queued: true }));
    });
    const ok = await useIntelligenceStore.getState().retryCredentials(12);
    expect(ok).toBe(true);
    expect(useIntelligenceStore.getState().mutateError).toBeNull();
  });

  it("asset 源 retryCredentials 直接拒绝(不发请求)", async () => {
    await useIntelligenceStore.getState().setSource({ type: "asset", id: 3 });
    fetchMock.mockClear();
    const ok = await useIntelligenceStore.getState().retryCredentials(12);
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loadTraffic:GET …/intelligence/12/traffic/t-1 → reference/req/resp 映射", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        reference: rawItem(12).credentials.traffic[0],
        req: "POST /admin/login HTTP/1.1",
        resp: "HTTP/1.1 302 Found",
        unavailable: false,
      }),
    );
    await useIntelligenceStore.getState().loadTraffic(12, "t-1");
    expect(lastPath()).toBe("/api/tasks/7/intelligence/12/traffic/t-1");
    const t = useIntelligenceStore.getState().traffic;
    expect(t?.reference?.url).toBe("http://demo.test/admin/login");
    expect(t?.req).toBe("POST /admin/login HTTP/1.1");
    expect(t?.resp).toBe("HTTP/1.1 302 Found");
    expect(t?.unavailable).toBe(false);
  });

  it("loadTraffic unavailable:true → 原始流量缺失,仅保留 excerpt 引用", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([])));
    await useIntelligenceStore.getState().setSource({ type: "asset", id: 3 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        reference: { id: "t-9", url: "http://demo.test/", method: "GET", status: 200, side: "request", excerpt: "GET /", accounts: [] },
        req: "",
        resp: "",
        unavailable: true,
      }),
    );
    await useIntelligenceStore.getState().loadTraffic(5, "t-9");
    expect(lastPath()).toBe("/api/assets/3/intelligence/5/traffic/t-9");
    const t = useIntelligenceStore.getState().traffic;
    expect(t?.unavailable).toBe(true);
    expect(t?.reference?.excerpt).toBe("GET /");
  });

  it("load 失败 → error 文案,不覆盖旧 items", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "数据库不可用", code: "http_500" }));
    await useIntelligenceStore.getState().load();
    const s = useIntelligenceStore.getState();
    expect(s.error).toBe("数据库不可用");
    expect(s.items).toHaveLength(1);
    expect(s.loading).toBe(false);
  });

  it("reset 清空 source 与筛选", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, rawPage([rawItem(12)])));
    await useIntelligenceStore.getState().setSource({ type: "task", id: 7 } as IntelligenceSource);
    useIntelligenceStore.getState().reset();
    const s = useIntelligenceStore.getState();
    expect(s.source).toBeNull();
    expect(s.items).toEqual([]);
    expect(s.kindFilter).toBe("");
    expect(s.page).toBe(1);
    expect(s.detail).toBeNull();
    expect(s.traffic).toBeNull();
  });
});
