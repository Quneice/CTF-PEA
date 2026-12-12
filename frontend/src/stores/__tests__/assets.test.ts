// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import type { ScopeRule } from "../../lib/companyScope";
import { ASSET_KINDS, EMPTY_ASSET_FILTERS, buildAssetQueryDsl, useAssetsStore } from "../useAssetsStore";

// server 契约(server/server.go 路由注册 + server/assets.go + db/companies.go,已 grep 核实):
// - GET /api/assets?type=&limit=&offset=        → {count,total,assets[]}(server Asset JSON 为
//   snake_case 且类型字段名是 type;桌面版 Asset.kind 由 store 映射,计划钦定)
// - GET /api/assets?dsl=&type=&limit=&offset=   → 同形;dsl 400(db.ValidateDSL)→ 错误文案
// - GET /api/assets/counts                      → {root_domain: n, ...}(裸 map,不包 envelope)
// - DELETE /api/assets                          → body {ids:[…]} → {deleted}(ids 空时 server 400)
// - GET /api/companies                          → CompanyWithScope[]:{id,name,nkey,logo?,created_at,
//   updated_at,scope:[{id,company_id,kind,domain?,net?,value?,raw,reason?}],asset_count}
// - POST /api/companies                         → body {name, logo, scope:[{kind,value}]} → 201
//   {id,created,scope_added,scope_skipped,scope_invalid,scope_errors?};重名 → 409 企业名称已存在
// - POST /api/companies/{id}/scope              → body {scope, reason, reset}:
//   reset 缺省/false = 追加(AddScopeInputsChecked),reset:true = 覆盖(UpdateScopeInputsChecked)
//   → {added, skipped, invalid, errors?, warnings?}
// - DELETE /api/companies/{id}                  → body(可选){delete_assets} → {deleted, assets_deleted}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

function rawAsset(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    type: "root_domain",
    company_id: 3,
    task_ids: [7],
    domain: "example.com",
    icp: "京ICP备123号",
    last_seen: "2026-11-22T10:00:00Z",
    ...overrides,
  };
}

function listBody(assets: unknown[], total = assets.length) {
  return { count: assets.length, total, assets };
}

function rawCompany(overrides: Record<string, unknown> = {}) {
  return {
    id: 3,
    name: "Acme",
    nkey: "acme",
    logo: "https://logo.example.com/acme.png",
    created_at: "2026-11-01T08:00:00Z",
    updated_at: "2026-11-20T08:00:00Z",
    asset_count: 12,
    scope: [
      { id: 5, company_id: 3, kind: "domain", domain: "example.com", raw: "example.com" },
      { id: 6, company_id: 3, kind: "cidr", net: "10.0.0.0/8", raw: "10.0.0.0/8", reason: "任务 #7" },
    ],
    ...overrides,
  };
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

/** 常规全局资产 mock:列表 / 计数 / 公司三路。 */
function mockGlobal(asset = rawAsset(), company = rawCompany()) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, { root_domain: 3, ip: "1" }));
    if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, [company]));
    if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([asset])));
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useAssetsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAssetsStore(资产库)", () => {
  it("ASSET_KINDS:六类资产类型页签,顺序与上游一致", () => {
    expect(ASSET_KINDS).toEqual(["root_domain", "ip", "subdomain", "app", "service", "endpoint"]);
  });

  it("load:列表/计数/公司三路并行拉取,snake_case 映射为桌面 Asset.kind/Company", async () => {
    mockGlobal(
      rawAsset({
        type: "service",
        task_ids: [7, 9],
        url: "https://example.com",
        status_code: 200,
        favicon_mmh3: "mmh3abc",
        extra: { cname: "cdn.example.com" },
        open_ports: [{ port: 443, service: "https" }],
      }),
    );
    await useAssetsStore.getState().load();
    const s = useAssetsStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.kind).toBe("root_domain");
    expect(s.assets).toHaveLength(1);
    expect(s.assets[0]).toMatchObject({
      id: 11,
      kind: "service",
      companyId: 3,
      taskIds: [7, 9],
      url: "https://example.com",
      statusCode: 200,
      faviconMmh3: "mmh3abc",
      extra: { cname: "cdn.example.com" },
      openPorts: [{ port: 443, service: "https" }],
    });
    expect(s.total).toBe(1);
    // 裸 map 计数:Number() 归一(含字符串数字)
    expect(s.counts).toEqual({ root_domain: 3, ip: 1 });
    expect(s.companies).toHaveLength(1);
    expect(s.companies[0]).toMatchObject({
      id: 3,
      name: "Acme",
      logo: "https://logo.example.com/acme.png",
      assetCount: 12,
    });
    expect(s.companies[0].scope).toEqual([
      { id: 5, companyId: 3, kind: "domain", domain: "example.com", raw: "example.com" },
      { id: 6, companyId: 3, kind: "cidr", net: "10.0.0.0/8", raw: "10.0.0.0/8", reason: "任务 #7" },
    ]);
    expect(s.companiesLoading).toBe(false);
    expect(calls().sort()).toEqual(
      [
        `${BASE}/api/assets?type=root_domain&limit=50&offset=0`,
        `${BASE}/api/assets/counts`,
        `${BASE}/api/companies`,
        `${BASE}/api/network/options`,
      ].sort(),
    );
  });

  it("setKind:切换类型重置分页/DSL/选择,type= 参数跟随新页签", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    useAssetsStore.setState({ page: 3, dsl: "domain=old", appliedDsl: "domain=old", pageSize: 25, selected: [11] });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useAssetsStore.getState().setKind("ip");
    const s = useAssetsStore.getState();
    expect(s.kind).toBe("ip");
    expect(s.page).toBe(1);
    expect(s.dsl).toBe("");
    expect(s.appliedDsl).toBe("");
    expect(s.pageSize).toBe(25);
    expect(s.selected).toEqual([]);
    expect(calls()).toContain(`${BASE}/api/assets?type=ip&limit=25&offset=0`);
  });

  it("runSearch:DSL 参数拼装 dsl+type+limit+offset;输入空白视作清除搜索", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, listBody([rawAsset({ type: "service", url: "https://example.com" })]))),
    );
    useAssetsStore.getState().setDsl("service_name = ssh AND port>8080");
    await useAssetsStore.getState().runSearch();
    expect(useAssetsStore.getState().appliedDsl).toBe("service_name = ssh AND port>8080");
    expect(useAssetsStore.getState().page).toBe(1);
    expect(calls()).toEqual([
      `${BASE}/api/assets?dsl=${encodeURIComponent("service_name = ssh AND port>8080")}&type=root_domain&limit=50&offset=0`,
    ]);

    // 清空输入再搜索 → 回到无 dsl 的普通列表
    useAssetsStore.getState().setDsl("   ");
    await useAssetsStore.getState().runSearch();
    expect(useAssetsStore.getState().appliedDsl).toBe("");
    expect(calls()[1]).toBe(`${BASE}/api/assets?type=root_domain&limit=50&offset=0`);
  });

  it("runSearch:server DSL 校验 400 → dslError 记录,列表清空", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "DSL 语法错误:表达式不完整" }));
    useAssetsStore.getState().setDsl("domain=");
    await useAssetsStore.getState().runSearch();
    const s = useAssetsStore.getState();
    expect(s.dslError).toContain("DSL 语法错误");
    expect(s.assets).toEqual([]);
    expect(s.total).toBe(0);
    expect(s.loading).toBe(false);
  });

  it("setPage/setPageSize:offset=(page-1)*size;改 pageSize 重置回第 1 页", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    // 返回非零 total(60 条):第 2 页仍是有效页,不会触发回夹
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { count: 1, total: 60, assets: [rawAsset()] })));
    await useAssetsStore.getState().setPage(2);
    expect(useAssetsStore.getState().page).toBe(2);
    expect(calls()[0]).toBe(`${BASE}/api/assets?type=root_domain&limit=50&offset=50`);

    await useAssetsStore.getState().setPageSize(25);
    const s = useAssetsStore.getState();
    expect(s.page).toBe(1);
    expect(s.pageSize).toBe(25);
    expect(calls()[1]).toBe(`${BASE}/api/assets?type=root_domain&limit=25&offset=0`);
  });

  it("loadList:结果清空(total=0)时页码越界也回夹第 1 页并重拉", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      return Promise.resolve(jsonResponse(200, { count: 0, total: 0, assets: [] }));
    });
    useAssetsStore.setState({ page: 3 });
    await useAssetsStore.getState().setPage(3);
    const s = useAssetsStore.getState();
    expect(s.page).toBe(1);
    expect(s.total).toBe(0);
    const listCalls = calls().filter((u) => u.startsWith(`${BASE}/api/assets?type=`));
    expect(listCalls).toHaveLength(2);
    expect(listCalls[0]).toBe(`${BASE}/api/assets?type=root_domain&limit=50&offset=100`);
    expect(listCalls[1]).toBe(`${BASE}/api/assets?type=root_domain&limit=50&offset=0`);
  });

  it("deleteAssets:DELETE /api/assets body {ids} → 成功后重拉列表与计数并清空选择", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    useAssetsStore.setState({ selected: [11, 12] });
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/assets` && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: 2 }));
      }
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, { root_domain: 1 }));
      if (url.startsWith(`${BASE}/api/assets/tree?`)) return Promise.resolve(jsonResponse(200, { nodes: [], matched: 0, total: 0 }));
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const deleted = await useAssetsStore.getState().deleteAssets([11, 12]);
    expect(deleted).toBe(2);
    expect(bodyOf(0)).toEqual({ ids: [11, 12] });
    expect(useAssetsStore.getState().deleting).toBe(false);
    expect(useAssetsStore.getState().selected).toEqual([]);
    // 重拉:列表 + 计数 + 资产树(页面显示的是树,不刷新会看到已删除的行)
    expect(calls().some((u) => u.startsWith(`${BASE}/api/assets?type=`))).toBe(true);
    expect(calls().filter((u) => u === `${BASE}/api/assets/counts`).length).toBe(1);
    expect(calls().some((u) => u.startsWith(`${BASE}/api/assets/tree?`))).toBe(true);
    expect(calls().some((u) => u === `${BASE}/api/companies`)).toBe(false);
    expect(useAssetsStore.getState().counts).toEqual({ root_domain: 1 });
  });

  it("deleteAssets:失败(server 400 ids required)→ deleteError 记录,返回 null", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "ids required" }));
    const deleted = await useAssetsStore.getState().deleteAssets([]);
    expect(deleted).toBeNull();
    expect(useAssetsStore.getState().deleteError).toContain("ids required");
    expect(useAssetsStore.getState().deleting).toBe(false);
  });

  it("createCompany:POST /api/companies body {name, scope} → scope_added/scope_errors 映射逐行成败,成功后重拉公司", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/companies` && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(201, {
            id: 9,
            created: true,
            scope_added: 2,
            scope_skipped: 0,
            scope_invalid: 1,
            scope_errors: ['???: "???" 不是有效的 domain 范围'],
          }),
        );
      }
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, [rawCompany({ id: 9, name: "Beta" })]));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const rules: ScopeRule[] = [
      { kind: "domain", value: "example.com" },
      { kind: "domain", value: "???" },
      { kind: "cidr", value: "10.0.0.0/8" },
    ];
    const result = await useAssetsStore.getState().createCompany("Beta", rules);
    expect(bodyOf(0)).toEqual({
      name: "Beta",
      scope: [
        { kind: "domain", value: "example.com" },
        { kind: "domain", value: "???" },
        { kind: "cidr", value: "10.0.0.0/8" },
      ],
    });
    expect(result.added).toBe(2);
    // 错误串 "{value}: {reason}" 按值回对编辑框行号(第 2 行是 ???)
    expect(result.failed).toEqual([{ line: 2, value: "???", reason: '"???" 不是有效的 domain 范围' }]);
    expect(useAssetsStore.getState().companyBusy).toBe(false);
    // 成功后重拉公司列表(POST 之外的 GET /api/companies)
    const companyGets = fetchMock.mock.calls.filter(([u, init]) => String(u) === `${BASE}/api/companies` && !init?.method);
    expect(companyGets.length).toBe(1);
    expect(useAssetsStore.getState().companies[0].name).toBe("Beta");
  });

  it("createCompany:重名 409 → 抛出(抽屉层展示),companyBusy 复位", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "企业名称已存在" }));
    await expect(useAssetsStore.getState().createCompany("Acme", [])).rejects.toThrow("企业名称已存在");
    expect(useAssetsStore.getState().companyBusy).toBe(false);
  });

  it("saveCompanyScope 追加:POST /companies/{id}/scope body {scope, reason} 不带 reset;结果按行回对", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/companies/3/scope` && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(200, {
            added: 1,
            skipped: 1,
            invalid: 1,
            errors: ['10.0.0.0/33: 无效 CIDR: 10.0.0.0/33'],
            warnings: ["存在无法匹配的畸形 IP 资产"],
          }),
        );
      }
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, [rawCompany()]));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const rules: ScopeRule[] = [
      { kind: "domain", value: "new.example.com" },
      { kind: "domain", value: "example.com" },
      { kind: "cidr", value: "10.0.0.0/33" },
    ];
    const result = await useAssetsStore.getState().saveCompanyScope(3, rules, "append", "手工补充");
    expect(bodyOf(0)).toEqual({
      scope: [
        { kind: "domain", value: "new.example.com" },
        { kind: "domain", value: "example.com" },
        { kind: "cidr", value: "10.0.0.0/33" },
      ],
      reason: "手工补充",
    });
    expect("reset" in bodyOf(0)).toBe(false);
    expect(result.added).toBe(1);
    expect(result.failed).toEqual([{ line: 3, value: "10.0.0.0/33", reason: "无效 CIDR: 10.0.0.0/33" }]);
    expect(result.warnings).toEqual(["存在无法匹配的畸形 IP 资产"]);
    expect(useAssetsStore.getState().scopeSaving).toBe(false);
    // 保存后重拉公司列表(asset_count/scope 变化)
    expect(calls().some((u) => u === `${BASE}/api/companies`)).toBe(true);
  });

  it("saveCompanyScope 覆盖:body 带 reset:true(替换既有规则);无 reason 时字段缺省", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/companies/3/scope` && init?.method === "POST") {
        return Promise.resolve(jsonResponse(200, { added: 2, skipped: 0, invalid: 0 }));
      }
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, [rawCompany()]));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const rules: ScopeRule[] = [
      { kind: "domain", value: "only.example.com" },
      { kind: "ip", value: "203.0.113.10" },
    ];
    const result = await useAssetsStore.getState().saveCompanyScope(3, rules, "replace");
    expect(bodyOf(0)).toEqual({
      scope: [
        { kind: "domain", value: "only.example.com" },
        { kind: "ip", value: "203.0.113.10" },
      ],
      reset: true,
    });
    expect(result.added).toBe(2);
    expect(result.failed).toEqual([]);
  });

  it("saveCompanyScope:公司不存在 404 → 抛出,scopeSaving 复位", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "company not found" }));
    await expect(
      useAssetsStore.getState().saveCompanyScope(999, [{ kind: "domain", value: "x.example.com" }], "append"),
    ).rejects.toThrow("company not found");
    expect(useAssetsStore.getState().scopeSaving).toBe(false);
  });

  it("deleteCompany:DELETE /api/companies/{id} body {delete_assets} → 返回 assets_deleted 并重拉公司+计数+列表", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/companies/3` && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: 1, assets_deleted: 4 }));
      }
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const assetsDeleted = await useAssetsStore.getState().deleteCompany(3, true);
    expect(assetsDeleted).toBe(4);
    expect(bodyOf(0)).toEqual({ delete_assets: true });
    expect(useAssetsStore.getState().companyDeleting).toBe(false);
    expect(useAssetsStore.getState().companies).toEqual([]);
    expect(calls().filter((u) => u === `${BASE}/api/assets/counts`).length).toBe(1);
    expect(calls().some((u) => u.startsWith(`${BASE}/api/assets?type=`))).toBe(true);
  });

  it("deleteCompany:失败 → companyDeleting 复位,返回 null", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "company not found" }));
    const assetsDeleted = await useAssetsStore.getState().deleteCompany(3, false);
    expect(assetsDeleted).toBeNull();
    expect(useAssetsStore.getState().companyDeleting).toBe(false);
    expect(useAssetsStore.getState().companyDeleteError).toContain("company not found");
  });

  it("选择:toggleSelect 勾/去勾,toggleSelectAll 全选/全不选,clearSelection 清空", () => {
    useAssetsStore.getState().toggleSelect(11);
    expect(useAssetsStore.getState().selected).toEqual([11]);
    useAssetsStore.getState().toggleSelect(11);
    expect(useAssetsStore.getState().selected).toEqual([]);
    useAssetsStore.getState().toggleSelectAll([1, 2, 3]);
    expect(useAssetsStore.getState().selected).toEqual([1, 2, 3]);
    // 已全选 → 全不选
    useAssetsStore.getState().toggleSelectAll([1, 2, 3]);
    expect(useAssetsStore.getState().selected).toEqual([]);
    // 部分选中 → 补齐全选
    useAssetsStore.getState().toggleSelect(1);
    useAssetsStore.getState().toggleSelectAll([1, 2, 3]);
    expect(useAssetsStore.getState().selected).toEqual([1, 2, 3]);
    useAssetsStore.getState().clearSelection();
    expect(useAssetsStore.getState().selected).toEqual([]);
  });

  it("列表加载失败 → error 文案(DSL 未启用场景)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      return Promise.resolve(jsonResponse(503, { error: "database unavailable" }));
    });
    await useAssetsStore.getState().load();
    const s = useAssetsStore.getState();
    expect(s.error).toContain("database unavailable");
    expect(s.loading).toBe(false);
  });

  it("公司列表失败:保留上一次快照并记录 companiesError(上游语义)", async () => {
    mockGlobal();
    await useAssetsStore.getState().load();
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url.startsWith(`${BASE}/api/assets?`)) return Promise.resolve(jsonResponse(200, listBody([])));
      return Promise.resolve(jsonResponse(500, { error: "boom" }));
    });
    await useAssetsStore.getState().load();
    const s = useAssetsStore.getState();
    expect(s.companiesError).toContain("boom");
    // 瞬时失败不吞掉上次成功的公司快照
    expect(s.companies).toHaveLength(1);
  });
});

  it("patchAnnotation 走 PATCH /assets/{id} 并重拉列表", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      if (url.startsWith(`${BASE}/api/assets/tree?`)) return Promise.resolve(jsonResponse(200, { nodes: [], matched: 0, total: 0 }));
      if (String(url).includes("/api/assets/42")) return Promise.resolve(jsonResponse(200, { ok: true }));
      return Promise.resolve(listBody([rawAsset()]));
    });
    vi.stubGlobal("fetch", fetchMock);

    const ok = await useAssetsStore.getState().patchAnnotation(42, { note: "手动备注", importance: "high" });
    expect(ok).toBe(true);
    // 标注保存后页面里的树也要刷新,否则用户仍看到旧的分类/状态。
    expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith(`${BASE}/api/assets/tree?`))).toBe(true);
    const patchCall = fetchMock.mock.calls.find(
      ([p, init]) => String(p).endsWith("/api/assets/42") && init?.method === "PATCH",
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ note: "手动备注", importance: "high" });

    // 失败 → false 且 error 记录
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (String(url).includes("/api/assets/42")) return Promise.resolve(jsonResponse(400, { error: "importance 只接受 high|medium|low|空" }));
      if (url === `${BASE}/api/assets/counts`) return Promise.resolve(jsonResponse(200, {}));
      if (url === `${BASE}/api/companies`) return Promise.resolve(jsonResponse(200, []));
      return Promise.resolve(listBody([rawAsset()]));
    });
    // 非法枚举:类型层拒收,运行时透过 JSON 直发以验证 server 校验链路
    const fail = await useAssetsStore.getState().patchAnnotation(42, { importance: "urgent" as unknown as "" });
    expect(fail).toBe(false);
    expect(useAssetsStore.getState().error).toContain("importance");
  });

describe("资产批量探活", () => {
  it("startProbe POST /api/assets/probe 并映射 job;refreshProbe GET 更新进度", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === `${BASE}/api/assets/probe` && method === "POST") {
        return Promise.resolve(
          jsonResponse(202, {
            job: {
              id: "probe-1", state: "running", total: 10, done: 0,
              alive: 0, offline: 0, errors: 0,
              started_at: "2026-12-10T07:00:00Z",
            },
          }),
        );
      }
      if (url === `${BASE}/api/assets/probe` && method === "GET") {
        return Promise.resolve(
          jsonResponse(200, {
            job: {
              id: "probe-1", state: "done", total: 10, done: 10,
              alive: 7, offline: 3, errors: 0,
              started_at: "2026-12-10T07:00:00Z", finished_at: "2026-12-10T07:00:10Z",
            },
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    const ok = await useAssetsStore.getState().startProbe({ ids: [11, 12] });
    expect(ok).toBe(true);
    const post = fetchMock.mock.calls.find((c) => (c[1]?.method ?? "GET") === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: [11, 12] });
    expect(useAssetsStore.getState().probeJob).toMatchObject({ id: "probe-1", state: "running", total: 10 });

    await useAssetsStore.getState().refreshProbe();
    expect(useAssetsStore.getState().probeJob).toMatchObject({
      state: "done", done: 10, alive: 7, offline: 3,
    });
  });
});


describe("资产树与结构化筛选", () => {
  it("buildAssetQueryDsl:用户 DSL 与筛选条件 AND 合并", () => {
    expect(buildAssetQueryDsl("", { ...EMPTY_ASSET_FILTERS, status: "alive", companyId: 3 })).toBe(
      'asset_status="alive" AND company_id=3',
    );
    expect(buildAssetQueryDsl("port=443", { ...EMPTY_ASSET_FILTERS, importance: "high", segmentId: 7 })).toBe(
      '(port=443) AND importance="high" AND segment_id=7',
    );
    expect(buildAssetQueryDsl("", EMPTY_ASSET_FILTERS)).toBe("");
  });

  it("setFilter:筛选进入列表 DSL 并重置页码/选择", async () => {
    mockGlobal();
    useAssetsStore.setState({ page: 3, selected: [11] });
    await useAssetsStore.getState().setFilter({ status: "offline" });
    const s = useAssetsStore.getState();
    expect(s.page).toBe(1);
    expect(s.selected).toEqual([]);
    expect(s.filters.status).toBe("offline");
    expect(calls()).toContain(
      `${BASE}/api/assets?dsl=${encodeURIComponent('asset_status="offline"')}&type=root_domain&limit=50&offset=0`,
    );
  });

  it("loadTree:GET /assets/tree 映射节点与 parent/network 字段", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`${BASE}/api/assets/tree?`)) {
        return Promise.resolve(
          jsonResponse(200, {
            matched: 2,
            total: 20,
            nodes: [
              { key: "a:1", kind: "ip", label: "10.0.0.5", asset_id: 1, asset_status: "alive", segment_id: 9, segment_label: "办公内网", segment_layer: "internal", services: 1, endpoints: 2, findings: 3, critical: 1, high: 2 },
              { key: "a:2", parent: "a:1", kind: "service", label: "https://10.0.0.5", asset_id: 2, via_pivot_id: 4, pivot_kind: "socks5", pivot_status: "active" },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useAssetsStore.setState({ kind: "ip" });
    await useAssetsStore.getState().loadTree();
    const s = useAssetsStore.getState();
    expect(s.treeLoading).toBe(false);
    expect(s.treeMatched).toBe(2);
    expect(s.treeTotal).toBe(20);
    expect(s.treeNodes).toHaveLength(2);
    expect(s.treeNodes[0]).toMatchObject({
      key: "a:1", kind: "ip", label: "10.0.0.5", assetStatus: "alive",
      segmentId: 9, segmentLabel: "办公内网", segmentLayer: "internal", services: 1, endpoints: 2,
      findings: 3, critical: 1, high: 2,
    });
    expect(s.treeNodes[1]).toMatchObject({ parent: "a:1", viaPivotId: 4, pivotKind: "socks5", pivotStatus: "active" });
    expect(calls().some((u) => u.includes("/api/assets/tree?type=ip"))).toBe(true);
  });
});
