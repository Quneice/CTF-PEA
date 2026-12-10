// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import type { ScopeRule } from "../../lib/companyScope";
import { ASSET_KINDS, useTaskAssetsStore } from "../useTaskAssetsStore";

// server 契约(server/server.go 路由注册 + server/assets.go + server/task_assets.go + db/asset_dsl.go):
// - GET /api/assets?task_id=&type=&limit=&offset=       → {count,total,assets[]}(server Asset JSON 为
//   snake_case 且类型字段名是 type;桌面版 Asset.kind 由 store 映射,计划钦定)
// - GET /api/assets?task_id=&dsl=&type=&limit=&offset=  → 同上;dsl 400(db.ValidateDSL)→ 错误文案
// - GET /api/assets/counts?task_id=                      → {root_domain: n, ...}(裸 map,不包 envelope)
// - POST /api/tasks/{id}/assets                          → body {asset_ids, source_summary}(summary 必填,
//   server normalizeTaskAssetSource 强制)→ {requested, attached, existing}
// - DELETE /api/tasks/{id}/assets/{assetID}              → {detached};未关联 → 404
// - GET /api/tasks/{id}/intent-assets                    → {assets: [{intent_id,asset_id,type,label,source,
//   source_summary,source_node_id?,source_task_id,inherited}]}
// - POST /api/tasks/{id}/assets                          → 绑定 body {asset_ids, source_summary};
//   scope 导入 body {scope:[{kind,value}]}(RegisterTaskAssetScopes:域名/IP upsert 全局资产
//   并挂任务;整批一次是全或无的原子事务,故逐条 {scope:[单条]} 换取逐行成败)
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

function rawAsset(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    type: "root_domain",
    task_ids: [7],
    domain: "example.com",
    icp: "京ICP备123号",
    task_source: "anchor",
    task_source_summary: "意图在黑板中锚定该资产",
    last_seen: "2026-11-22T10:00:00Z",
    ...overrides,
  };
}

function listBody(assets: unknown[], total = assets.length) {
  return { count: assets.length, total, assets };
}

const fetchMock = vi.fn<typeof fetch>();

/** 取第 n 次 POST/DELETE 调用的 JSON body。 */
function bodyOf(n: number): Record<string, unknown> {
  const init = fetchMock.mock.calls[n][1];
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

function calls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

/** 常规任务域 mock:列表/计数/意图锚点资产三路。 */
function mockTaskScope(asset = rawAsset()) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${BASE}/api/assets/counts?`)) {
      return Promise.resolve(jsonResponse(200, { root_domain: 3, ip: 1 }));
    }
    if (url.startsWith(`${BASE}/api/tasks/7/intent-assets`)) {
      return Promise.resolve(
        jsonResponse(200, {
          assets: [
            {
              intent_id: 21,
              asset_id: 11,
              type: "root_domain",
              label: "example.com",
              source: "anchor",
              source_summary: "意图在黑板中锚定该资产",
              source_node_id: 33,
              source_task_id: 7,
              inherited: false,
            },
            {
              intent_id: 22,
              asset_id: 12,
              type: "ip",
              label: "203.0.113.9",
              source: "agent",
              source_summary: "子任务发现",
              source_task_id: 5,
              inherited: true,
            },
          ],
        }),
      );
    }
    if (url.startsWith(`${BASE}/api/assets?`)) {
      return Promise.resolve(jsonResponse(200, listBody([asset])));
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskAssetsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTaskAssetsStore(任务 assets tab)", () => {
  it("open:列表/计数/意图锚点并行拉取,server Asset snake_case 映射为桌面 kind", async () => {
    mockTaskScope(
      rawAsset({
        task_ids: [7, 9],
        open_ports: [{ port: 443, service: "https" }],
      }),
    );
    await useTaskAssetsStore.getState().open("7");
    const s = useTaskAssetsStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.kind).toBe("root_domain");
    expect(s.assets).toHaveLength(1);
    expect(s.assets[0]).toMatchObject({
      id: 11,
      kind: "root_domain",
      domain: "example.com",
      taskIds: [7, 9],
      taskSource: "anchor",
      taskSourceSummary: "意图在黑板中锚定该资产",
    });
    expect(s.total).toBe(1);
    expect(s.counts).toEqual({ root_domain: 3, ip: 1 });
    expect(s.intentAssets).toHaveLength(2);
    expect(s.intentAssets[0]).toMatchObject({
      intentId: "21",
      assetId: "11",
      kind: "root_domain",
      label: "example.com",
      source: "anchor",
      sourceNodeId: "33",
      inherited: false,
    });
    expect(s.intentAssets[1]).toMatchObject({ intentId: "22", inherited: true, sourceTaskId: "5" });
    expect(calls().sort()).toEqual(
      [
        `${BASE}/api/assets?task_id=7&type=root_domain&limit=50&offset=0`,
        `${BASE}/api/assets/counts?task_id=7`,
        `${BASE}/api/tasks/7/intent-assets`,
      ].sort(),
    );
  });

  it("ASSET_KINDS:六类资产类型页签,顺序与上游一致", () => {
    expect(ASSET_KINDS).toEqual(["root_domain", "ip", "subdomain", "app", "service", "endpoint"]);
  });

  it("setKind:切换类型重置分页与 DSL 搜索,type= 参数跟随新页签", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    useTaskAssetsStore.setState({ page: 3, dsl: "domain=old", appliedDsl: "domain=old", pageSize: 25 });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      if (url.startsWith(`${BASE}/api/assets/counts?`)) return Promise.resolve(jsonResponse(200, {}));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskAssetsStore.getState().setKind("ip");
    const s = useTaskAssetsStore.getState();
    expect(s.kind).toBe("ip");
    expect(s.page).toBe(1);
    expect(s.dsl).toBe("");
    expect(s.appliedDsl).toBe("");
    expect(s.pageSize).toBe(25);
    expect(calls()).toContain(`${BASE}/api/assets?task_id=7&type=ip&limit=25&offset=0`);
  });

  it("runSearch:DSL 参数拼装 task_id+dsl+type+limit+offset;输入空白视作清除搜索", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, listBody([rawAsset({ type: "service", url: "https://example.com" })]))),
    );
    useTaskAssetsStore.getState().setDsl("service_name = ssh AND port>8080");
    await useTaskAssetsStore.getState().runSearch();
    expect(useTaskAssetsStore.getState().appliedDsl).toBe("service_name = ssh AND port>8080");
    expect(useTaskAssetsStore.getState().page).toBe(1);
    expect(calls()).toEqual([
      `${BASE}/api/assets?task_id=7&dsl=${encodeURIComponent("service_name = ssh AND port>8080")}&type=root_domain&limit=50&offset=0`,
    ]);

    // 清空输入再搜索 → 回到无 dsl 的普通列表
    useTaskAssetsStore.getState().setDsl("   ");
    await useTaskAssetsStore.getState().runSearch();
    expect(useTaskAssetsStore.getState().appliedDsl).toBe("");
    expect(calls()[1]).toBe(`${BASE}/api/assets?task_id=7&type=root_domain&limit=50&offset=0`);
  });

  it("runSearch:server DSL 校验 400 → dslError 记录,列表清空,不发 toast 崩溃", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "DSL 语法错误:表达式不完整" }));
    useTaskAssetsStore.getState().setDsl("domain=");
    await useTaskAssetsStore.getState().runSearch();
    const s = useTaskAssetsStore.getState();
    expect(s.dslError).toContain("DSL 语法错误");
    expect(s.assets).toEqual([]);
    expect(s.total).toBe(0);
    expect(s.loading).toBe(false);
  });

  it("setPage/setPageSize:offset=(page-1)*size;改 pageSize 重置回第 1 页", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    // 返回非零 total(60 条):第 2 页仍是有效页,不会触发回夹
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { count: 1, total: 60, assets: [rawAsset()] })));
    await useTaskAssetsStore.getState().setPage(2);
    expect(useTaskAssetsStore.getState().page).toBe(2);
    expect(calls()[0]).toBe(`${BASE}/api/assets?task_id=7&type=root_domain&limit=50&offset=50`);

    await useTaskAssetsStore.getState().setPageSize(25);
    const s = useTaskAssetsStore.getState();
    expect(s.page).toBe(1);
    expect(s.pageSize).toBe(25);
    expect(calls()[1]).toBe(`${BASE}/api/assets?task_id=7&type=root_domain&limit=25&offset=0`);
  });

  it("loadList:结果清空(total=0)时页码越界也回夹第 1 页并重拉", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { count: 0, total: 0, assets: [] })));
    useTaskAssetsStore.setState({ page: 3 });
    await useTaskAssetsStore.getState().refresh();
    const s = useTaskAssetsStore.getState();
    expect(s.page).toBe(1);
    expect(s.total).toBe(0);
    // refresh 三路并行,列表两次请求:第一次越界 offset=100 → 回夹后 offset=0
    const listCalls = calls().filter((u) => u.startsWith(`${BASE}/api/assets?task_id=7`));
    expect(listCalls).toHaveLength(2);
    expect(listCalls[0]).toBe(`${BASE}/api/assets?task_id=7&type=root_domain&limit=50&offset=100`);
    expect(listCalls[1]).toBe(`${BASE}/api/assets?task_id=7&type=root_domain&limit=50&offset=0`);
  });

  it("attachAssets:POST /tasks/7/assets body {asset_ids, source_summary} → 成功后重拉列表与计数", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    let posts = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/tasks/7/assets` && init?.method === "POST") {
        posts++;
        return Promise.resolve(jsonResponse(200, { requested: 2, attached: 1, existing: 1 }));
      }
      if (url.startsWith(`${BASE}/api/assets?`) || url.startsWith(`${BASE}/api/assets/counts?`)) {
        return Promise.resolve(jsonResponse(200, listBody([])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useTaskAssetsStore.getState().attachAssets([3, 4]);
    expect(ok).toBe(true);
    expect(posts).toBe(1);
    expect(bodyOf(0)).toEqual({ asset_ids: [3, 4], source_summary: "人工加入任务" });
    // 成功后 refresh:任务列表 + 计数都重拉
    expect(calls().filter((u) => u.startsWith(`${BASE}/api/assets?`)).length).toBe(1);
    expect(calls().filter((u) => u.startsWith(`${BASE}/api/assets/counts?`)).length).toBe(1);
    expect(useTaskAssetsStore.getState().attachBusy).toBe(false);
  });

  it("attachAssets:失败(如 summary 缺失/资产不存在)→ attachError 记录,返回 false", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "asset_ids is required" }));
    const ok = await useTaskAssetsStore.getState().attachAssets([]);
    expect(ok).toBe(false);
    expect(useTaskAssetsStore.getState().attachError).toContain("asset_ids is required");
  });

  it("detachAsset:DELETE /tasks/7/assets/{assetId} → 成功后重拉;404 未关联 → detachError", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/tasks/7/assets/11` && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { detached: 11 }));
      }
      if (url.startsWith(`${BASE}/api/assets?`) || url.startsWith(`${BASE}/api/assets/counts?`)) {
        return Promise.resolve(jsonResponse(200, listBody([])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useTaskAssetsStore.getState().detachAsset(11);
    expect(ok).toBe(true);
    expect(calls()[0]).toBe(`${BASE}/api/tasks/7/assets/11`);
    expect(useTaskAssetsStore.getState().detachBusyId).toBeNull();

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "asset is not associated with this task" }));
    const miss = await useTaskAssetsStore.getState().detachAsset(11);
    expect(miss).toBe(false);
    expect(useTaskAssetsStore.getState().detachError).toContain("asset is not associated");
  });

  it("importScopeRules:逐条 POST /tasks/7/assets {scope:[单条]},kind 原样透传,失败行逐行回报后重拉列表+计数", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    const seen: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/tasks/7/assets` && init?.method === "POST") {
        seen.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (seen.length === 2) return Promise.resolve(jsonResponse(400, { error: '第 1 条范围无效: "???" 不是有效的 domain 范围' }));
        return Promise.resolve(jsonResponse(200, { requested: 1, assets_linked: 1, assets_existing: 0, scopes_added: 1, scopes_existing: 0 }));
      }
      if (url.startsWith(`${BASE}/api/assets?`) || url.startsWith(`${BASE}/api/assets/counts?`)) {
        return Promise.resolve(jsonResponse(200, listBody([])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const rules: ScopeRule[] = [
      { kind: "domain", value: "example.com" },
      { kind: "domain", value: "???" },
      { kind: "ip", value: "203.0.113.10" },
      { kind: "cidr", value: "10.0.0.0/8" },
    ];
    const result = await useTaskAssetsStore.getState().importScopeRules(rules);
    // 逐条调用,单条 scope 数组;domain|ip|cidr 原样透传(ParseScopeInput 同值域,无需映射)
    expect(seen).toEqual([
      { scope: [{ kind: "domain", value: "example.com" }] },
      { scope: [{ kind: "domain", value: "???" }] },
      { scope: [{ kind: "ip", value: "203.0.113.10" }] },
      { scope: [{ kind: "cidr", value: "10.0.0.0/8" }] },
    ]);
    expect(result.added).toBe(3);
    expect(result.failed).toEqual([{ line: 2, value: "???", reason: '第 1 条范围无效: "???" 不是有效的 domain 范围' }]);
    expect(useTaskAssetsStore.getState().importing).toBe(false);
    // 导入落库 = upsert 资产并挂任务:列表与计数都重拉,否则用户看不到导入效果
    expect(calls().some((u) => u.startsWith(`${BASE}/api/assets?task_id=7&type=root_domain&`))).toBe(true);
    expect(calls().some((u) => u.startsWith(`${BASE}/api/assets/counts?task_id=7`))).toBe(true);
    expect(useTaskAssetsStore.getState().importResult?.added).toBe(3);
  });

  it("searchCandidates:全局资产搜索(无 task_id),供绑定抽屉选择", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/assets?dsl=${encodeURIComponent("service_name=ssh")}&limit=50&offset=0`) {
        return Promise.resolve(jsonResponse(200, listBody([rawAsset({ type: "service", task_ids: [7] })])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskAssetsStore.getState().searchCandidates("service_name=ssh");
    const s = useTaskAssetsStore.getState();
    expect(s.candidates).toHaveLength(1);
    expect(s.candidates[0].kind).toBe("service");
    expect(s.candidates[0].taskIds).toEqual([7]);
    expect(s.candidatesLoading).toBe(false);
  });

  it("reset/open:切换任务清空上一任务的列表/计数/搜索/导入结果", async () => {
    mockTaskScope();
    await useTaskAssetsStore.getState().open("7");
    useTaskAssetsStore.setState({
      dsl: "leftover",
      appliedDsl: "leftover",
      page: 4,
      importResult: { added: 1, failed: [] },
    });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      if (url.startsWith(`${BASE}/api/assets/counts?`)) return Promise.resolve(jsonResponse(200, {}));
      if (url.startsWith(`${BASE}/api/tasks/8/intent-assets`)) return Promise.resolve(jsonResponse(200, { assets: [] }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskAssetsStore.getState().open("8");
    const s = useTaskAssetsStore.getState();
    expect(s.taskId).toBe("8");
    expect(s.page).toBe(1);
    expect(s.dsl).toBe("");
    expect(s.appliedDsl).toBe("");
    expect(s.importResult).toBeNull();
    expect(s.assets).toEqual([]);
    expect(calls()).toContain(`${BASE}/api/assets?task_id=8&type=root_domain&limit=50&offset=0`);
    expect(calls().some((u) => u.includes("task_id=7"))).toBe(false);
  });

  it("列表加载失败 → error 文案(非 DSL 场景)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`${BASE}/api/assets/counts?`)) return Promise.resolve(jsonResponse(200, {}));
      if (url.startsWith(`${BASE}/api/tasks/7/intent-assets`)) return Promise.resolve(jsonResponse(200, { assets: [] }));
      return Promise.resolve(jsonResponse(503, { error: "database unavailable" }));
    });
    await useTaskAssetsStore.getState().open("7");
    const s = useTaskAssetsStore.getState();
    expect(s.error).toContain("database unavailable");
    expect(s.loading).toBe(false);
  });
});
