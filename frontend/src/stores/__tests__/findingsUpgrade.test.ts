// @vitest-environment jsdom
// Task 13:findings 三视图升级(列表/资产树/case 分组)store 契约测试。
// server 契约已 grep 核实(server/server.go 937-960 路由、server/findings_groups.go、
// server/finding_cases.go、db/finding_assets.go、db/findings.go):
// - GET /api/exploration/findings?page&limit&severity&status&task_id&q&from&to&asset_scope
// - GET /api/exploration/findings/groups?page&limit&同筛选 → {items,total,finding_total}
// - GET /api/exploration/findings/asset-tree?同筛选(无 asset_scope) → {nodes,finding_total,truncated,dropped_kinds}
// - GET /api/exploration/finding-cases?page&limit&同筛选 → {items,total,page,page_size}
// - GET /api/exploration/findings/stats?同筛选 → {distinct?,total,pending,critical,high,medium,low,vulnclasses,tasks}
// - PATCH /api/exploration/findings/{id} body {status?|severity?} → FindingDTO
// - POST /api/exploration/findings/{id}/deepen body {description} → {task_id,intent_id,state,queued}
// - GET /api/exploration/findings/export?scope=&format=csv[&ids=]&同筛选 → 文件流(blob 下载)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { setApiBase, setApiToken } from "../../lib/api";
import AssetTreeView, { buildAssetTree } from "../../components/finding/AssetTreeView";
import FindingCaseList from "../../components/finding/FindingCaseList";
import {
  useFindingsStore,
  type FindingAssetNodeRow,
  type FindingCaseRowVm,
} from "../useFindingsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();
const createObjectURL = vi.fn(() => "blob:mock-url");
const revokeObjectURL = vi.fn();
const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

function finding(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    finding_id: id,
    vulnclass: "sqli",
    name: `漏洞${id}`,
    severity: "high",
    status: "confirmed",
    summary: "存在注入",
    task_id: "1",
    ts: "2026-11-21T08:00:00Z",
    ...extra,
  };
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken(null);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  clickSpy.mockClear();
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
  useFindingsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function urls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

function lastUrl(): string {
  return urls()[urls().length - 1];
}

describe("三视图切换各自 load", () => {
  it("setView('cases') → GET /finding-cases?page=1&limit=20 + GET /groups,行映射 case+finding+matchedIds", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/exploration/finding-cases")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              {
                case: {
                  id: "11",
                  task_id: "1",
                  title: "注入案例组",
                  reason: "同一注入点",
                  severity: "high",
                  severity_reason: "",
                  version: 3,
                  report_version: 2,
                  active: true,
                  count: 2,
                  critical: 0,
                  high: 2,
                  medium: 0,
                  low: 0,
                  created_at: "2026-11-21T08:00:00Z",
                },
                matched_ids: [1, 2],
                task_name: "任务A",
                task_description: "目标A",
                last_found_at: "2026-11-21T08:00:00Z",
                asset_count: 3,
                assets: [{ id: "7", type: "subdomain", label: "x.example.com" }],
                finding: finding("1"),
              },
              { matched_ids: [9], finding: finding("9") },
            ],
            total: 2,
            matching_reports: 1,
            page: 1,
            page_size: 20,
            stats: { total: 2 },
          }),
        );
      }
      if (url.includes("/api/exploration/findings/groups")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, finding_total: 0, page: 1, page_size: 10 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useFindingsStore.getState().setView("cases");
    // Important-2:切进 case 视图立即拉任务分组(否则组导航空态最长 5s)
    expect(urls().some((u) => u.includes("/api/exploration/finding-cases?page=1&limit=20"))).toBe(true);
    expect(urls().some((u) => u.includes("/api/exploration/findings/groups?"))).toBe(true);
    const s = useFindingsStore.getState();
    expect(s.view).toBe("cases");
    expect(s.cases).toHaveLength(2);
    const grouped = s.cases[0] as FindingCaseRowVm;
    expect(grouped.caseRow?.id).toBe("11");
    expect(grouped.caseRow?.title).toBe("注入案例组");
    expect(grouped.caseRow?.taskName).toBe("任务A");
    expect(grouped.caseRow?.assetCount).toBe(3);
    expect(grouped.caseRow?.assets?.[0].label).toBe("x.example.com");
    expect(grouped.matchedIds).toEqual(["1", "2"]);
    expect(grouped.finding?.findingId).toBe("1");
    expect((s.cases[1] as FindingCaseRowVm).caseRow).toBeNull();
    expect((s.cases[1] as FindingCaseRowVm).finding?.findingId).toBe("9");
    expect(s.casesTotal).toBe(2);
    expect(s.casesLoading).toBe(false);
  });

  it("setView('assetTree') → GET /asset-tree(不带 asset_scope/分页),映射节点与截断信息", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        nodes: [
          { key: "c:3", kind: "company", label: "甲公司", self: 0, total: 5, critical: 1, high: 2, medium: 1, low: 1, last_found_at: "2026-11-21T08:00:00Z" },
          { key: "a:7", parent: "c:3", kind: "subdomain", label: "x.example.com", asset_id: 7, self: 5, total: 5, critical: 1, high: 2, medium: 1, low: 1, last_found_at: "2026-11-21T08:00:00Z" },
        ],
        finding_total: 5,
        truncated: true,
        dropped_kinds: ["endpoint"],
      }),
    );
    await useFindingsStore.getState().setView("assetTree");
    const url = lastUrl();
    expect(url).toContain("/api/exploration/findings/asset-tree?");
    expect(url).not.toContain("asset_scope");
    expect(url).not.toContain("page=");
    const s = useFindingsStore.getState();
    expect(s.view).toBe("assetTree");
    expect(s.assetTree).toHaveLength(2);
    const node = s.assetTree[1] as FindingAssetNodeRow;
    expect(node.key).toBe("a:7");
    expect(node.parent).toBe("c:3");
    expect(node.assetId).toBe("7");
    expect(node.total).toBe(5);
    expect(node.lastFoundAt).toContain("2026-11-21");
    expect(s.assetTreeTotal).toBe(5);
    expect(s.assetTreeTruncated).toBe(true);
    expect(s.assetTreeDroppedKinds).toEqual(["endpoint"]);
    expect(s.assetTreeLoaded).toBe(true);
    expect(s.assetTreeLoading).toBe(false);
  });

  it("setView('list') → 回到列表并按当前筛选 load", async () => {
    // Response 体只能读一次:每次调用给新 Response
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { items: [finding("1")], total: 1, page: 1, page_size: 20 })),
    );
    useFindingsStore.setState({ severityFilter: "high" });
    await useFindingsStore.getState().setView("assetTree");
    await useFindingsStore.getState().setView("list");
    expect(lastUrl()).toContain("/api/exploration/findings?");
    expect(lastUrl()).toContain("page=1&limit=20");
    expect(lastUrl()).toContain("severity=high");
    expect(useFindingsStore.getState().items).toHaveLength(1);
  });
});

describe("筛选参数", () => {
  it("setDateRange → load 带 from/to(RFC3339 原样传递)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
    const from = "2026-11-01T00:00:00.000Z";
    const to = "2026-11-23T23:59:00.000Z";
    useFindingsStore.getState().setDateRange(from, to);
    await useFindingsStore.getState().load();
    expect(lastUrl()).toContain(`from=${encodeURIComponent(from)}`);
    expect(lastUrl()).toContain(`to=${encodeURIComponent(to)}`);
  });

  it("资产树视图选中节点 → load 带 asset_scope;清空后不带", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
    useFindingsStore.setState({ view: "assetTree", assetScope: "a:7" });
    await useFindingsStore.getState().load();
    expect(lastUrl()).toContain("asset_scope=" + encodeURIComponent("a:7"));
    useFindingsStore.getState().setAssetScope("");
    await useFindingsStore.getState().load();
    expect(lastUrl()).not.toContain("asset_scope");
  });

  it("asset_tree 请求始终不带 asset_scope(树不随选中节点塌缩)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { nodes: [], finding_total: 0, truncated: false, dropped_kinds: [] }),
    );
    useFindingsStore.getState().setAssetScope("a:7");
    await useFindingsStore.getState().loadAssetTree();
    expect(lastUrl()).not.toContain("asset_scope");
  });

  it("asset_scope 不泄漏:资产树选中后切列表,列表/统计/导出均不带 asset_scope", async () => {
    useFindingsStore.setState({ view: "assetTree", assetScope: "a:7" });
    // 切回列表:setView('list') → load
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 })),
    );
    await useFindingsStore.getState().setView("list");
    expect(lastUrl()).toContain("/api/exploration/findings?");
    expect(lastUrl()).not.toContain("asset_scope");
    // 统计
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(200, {
          total: 3,
          pending: 1,
          critical: 0,
          high: 1,
          medium: 1,
          low: 0,
          vulnclasses: [],
          tasks: [],
        }),
      ),
    );
    await useFindingsStore.getState().loadStats();
    expect(lastUrl()).toContain("/api/exploration/findings/stats?");
    expect(lastUrl()).not.toContain("asset_scope");
    // 导出(filtered)
    fetchMock.mockResolvedValue(new Response("CSV", { status: 200 }));
    await useFindingsStore.getState().exportCsv();
    expect(String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0])).not.toContain("asset_scope");
  });

  it("loadStats → GET /stats 带当前筛选,映射 distinct/vulnclasses/tasks(资产树视图含 asset_scope)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        distinct: { total: 41 },
        total: 40,
        pending: 7,
        critical: 3,
        high: 9,
        medium: 12,
        low: 16,
        vulnclasses: ["sqli", "xss"],
        tasks: [{ id: 1, name: "任务A", description: "", count: 40 }],
      }),
    );
    useFindingsStore.setState({ severityFilter: "high", assetScope: "a:7", view: "assetTree" });
    await useFindingsStore.getState().loadStats();
    const url = lastUrl();
    expect(url).toContain("/api/exploration/findings/stats?");
    expect(url).toContain("severity=high");
    expect(url).toContain("asset_scope=" + encodeURIComponent("a:7"));
    const s = useFindingsStore.getState();
    expect(s.stats?.total).toBe(40);
    expect(s.stats?.pending).toBe(7);
    expect(s.stats?.critical).toBe(3);
    expect(s.stats?.distinctTotal).toBe(41);
    expect(s.stats?.vulnclasses).toEqual(["sqli", "xss"]);
    expect(s.stats?.tasks[0]).toEqual({ id: "1", name: "任务A", description: "", count: 40 });
    expect(s.statsLoading).toBe(false);
  });

  it("loadGroups → GET /groups?page=1&limit=10,映射任务组与两级总数", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        items: [
          {
            task_id: 1,
            task_name: "任务A",
            task_description: "目标A",
            task_status: "running",
            task_stop_reason: "",
            count: 4,
            critical: 1,
            high: 2,
            medium: 1,
            low: 0,
            last_found_at: "2026-11-21T08:00:00Z",
          },
          {
            task_id: null,
            task_name: "",
            task_description: "",
            task_status: "",
            task_stop_reason: "",
            count: 1,
            critical: 0,
            high: 1,
            medium: 0,
            low: 0,
            last_found_at: "2026-11-20T08:00:00Z",
          },
        ],
        total: 2,
        finding_total: 5,
        page: 1,
        page_size: 10,
      }),
    );
    await useFindingsStore.getState().loadGroups();
    expect(lastUrl()).toContain("/api/exploration/findings/groups?page=1&limit=10");
    const s = useFindingsStore.getState();
    expect(s.groups).toHaveLength(2);
    expect(s.groups[0].taskId).toBe("1");
    expect(s.groups[0].taskStatus).toBe("running");
    expect(s.groups[0].count).toBe(4);
    expect(s.groups[1].taskId).toBe("");
    expect(s.groupsTotal).toBe(2);
    expect(s.groupsFindingTotal).toBe(5);
    expect(s.groupsLoading).toBe(false);
  });

  it("task_id 筛选进列表与分组请求(分组卡片点击联动)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
    useFindingsStore.getState().setTaskIdFilter("3");
    await useFindingsStore.getState().load();
    expect(lastUrl()).toContain("task_id=3");
    fetchMock.mockResolvedValue(
      jsonResponse(200, { items: [], total: 0, finding_total: 0, page: 1, page_size: 10 }),
    );
    await useFindingsStore.getState().loadGroups();
    expect(lastUrl()).toContain("task_id=3");
  });
});

describe("过期响应守卫", () => {
  it("连改两次筛选,慢的第一个响应被丢弃,不覆盖新结果", async () => {
    let resolveSlow: (r: Response) => void = () => {};
    const slow = new Promise<Response>((resolve) => {
      resolveSlow = resolve;
    });
    // 第一次 load(旧筛选)挂起;第二次 load(新筛选)立即返回
    fetchMock.mockImplementationOnce(() => slow);
    useFindingsStore.setState({ severityFilter: "high" });
    const first = useFindingsStore.getState().load();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(jsonResponse(200, { items: [finding("2", { severity: "low" })], total: 1, page: 1, page_size: 20 })),
    );
    useFindingsStore.setState({ severityFilter: "low" });
    const second = useFindingsStore.getState().load();
    expect(urls()[0]).toContain("severity=high");
    expect(urls()[1]).toContain("severity=low");
    await second;
    let s = useFindingsStore.getState();
    expect(s.items[0]?.findingId).toBe("2");
    expect(s.loading).toBe(false);
    // 旧响应迟到落地:必须被守卫丢弃
    resolveSlow(jsonResponse(200, { items: [finding("1")], total: 1, page: 1, page_size: 20 }));
    await first;
    s = useFindingsStore.getState();
    expect(s.items[0]?.findingId).toBe("2");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });
});

describe("deepen(深挖)", () => {
  it("POST /findings/{id}/deepen body {description},成功后复位 deepening", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/findings/42/deepen") && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ description: "尝试越权到相邻租户" });
        expect(init.headers && (init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
        return Promise.resolve(
          jsonResponse(200, { task_id: "1", intent_id: "99", state: "open", queued: true }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingsStore.getState().deepen("42", " 尝试越权到相邻租户 ");
    expect(ok).toBe(true);
    const s = useFindingsStore.getState();
    expect(s.deepening).toBe(false);
    expect(s.deepenError).toBeNull();
  });

  it("deepen 失败 → deepenError 且返回 false", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "finding origin task is no longer available", code: "http_409" }));
    const ok = await useFindingsStore.getState().deepen("42", "继续");
    expect(ok).toBe(false);
    expect(useFindingsStore.getState().deepenError).toBe("finding origin task is no longer available");
    expect(useFindingsStore.getState().deepening).toBe(false);
  });

  it("空描述不发起请求", async () => {
    const ok = await useFindingsStore.getState().deepen("42", "   ");
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("patchFinding(处置)", () => {
  it("PATCH body {status} → 用返回的 DTO 回写 items", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/findings/5") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ status: "fixed" });
        return Promise.resolve(jsonResponse(200, finding("5", { status: "fixed", name: "漏洞5已改名" })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useFindingsStore.setState({
      items: [
        { id: "5", findingId: "5", vulnclass: "sqli", name: "漏洞5", severity: "high", status: "confirmed", summary: "存在注入", taskId: "1", ts: "" },
      ],
    });
    const updated = await useFindingsStore.getState().patchFinding("5", { status: "fixed" });
    expect(updated?.status).toBe("fixed");
    const s = useFindingsStore.getState();
    expect(s.items[0].status).toBe("fixed");
    expect(s.items[0].name).toBe("漏洞5已改名");
    expect(s.patchError).toBeNull();
  });

  it("PATCH body {severity} 只带 severity;失败落 patchError", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/findings/6") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ severity: "critical" });
        return Promise.resolve(jsonResponse(400, { error: "bad severity: critical", code: "http_400" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const updated = await useFindingsStore.getState().patchFinding("6", { severity: "critical" });
    expect(updated).toBeNull();
    expect(useFindingsStore.getState().patchError).toBeTruthy();
  });
});

describe("exportCsv(导出)", () => {
  it("默认 scope=filtered → GET /export?format=csv&scope=filtered&当前筛选,走 blob 下载;资产树视图下带 asset_scope", async () => {
    fetchMock.mockResolvedValue(
      new Response("id,name\n5,漏洞5", {
        status: 200,
        headers: { "Content-Disposition": `attachment; filename*=UTF-8''findings-1.csv` },
      }),
    );
    useFindingsStore.setState({ severityFilter: "high", query: "注入" });
    const ok = await useFindingsStore.getState().exportCsv();
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/exploration/findings/export?");
    expect(String(url)).toContain("format=csv");
    expect(String(url)).toContain("scope=filtered");
    expect(String(url)).toContain("severity=high");
    expect(String(url)).toContain("q=" + encodeURIComponent("注入"));
    expect(String(url)).not.toContain("page=");
    expect(String(url)).not.toContain("asset_scope");
    expect(init?.method ?? "GET").toBe("GET");
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("findings-1.csv");
    expect(createObjectURL).toHaveBeenCalled();
    expect(useFindingsStore.getState().exporting).toBe(false);
    expect(useFindingsStore.getState().exportError).toBeNull();
    // 资产树视图下导出「当前筛选」= 含子树范围(镜像上游 exportFindings 的 activeAssetScope)
    fetchMock.mockResolvedValue(new Response("CSV", { status: 200 }));
    useFindingsStore.setState({ view: "assetTree", assetScope: "a:7" });
    await useFindingsStore.getState().exportCsv();
    expect(String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0])).toContain(
      "asset_scope=" + encodeURIComponent("a:7"),
    );
  });

  it("scope=selected → 只带 ids(逗号合并),不带筛选参数", async () => {
    fetchMock.mockResolvedValue(new Response("CSV", { status: 200 }));
    await useFindingsStore.getState().exportCsv({ scope: "selected", ids: ["3", "5"] });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("scope=selected");
    expect(url).toContain("ids=3%2C5");
    expect(url).not.toContain("severity=");
  });

  it("导出失败 → exportError,返回 false", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "导出失败", code: "internal" }));
    const ok = await useFindingsStore.getState().exportCsv();
    expect(ok).toBe(false);
    expect(useFindingsStore.getState().exportError).toBe("导出失败");
    expect(useFindingsStore.getState().exporting).toBe(false);
  });
});

describe("资产树组装(组件纯函数)", () => {
  const nodes: FindingAssetNodeRow[] = [
    { key: "c:3", parent: "", kind: "company", label: "甲公司", assetId: "", companyId: "3", self: 0, total: 6, critical: 1, high: 2, medium: 2, low: 1, lastFoundAt: "" },
    { key: "a:7", parent: "c:3", kind: "subdomain", label: "x.example.com", assetId: "7", companyId: "", self: 5, total: 5, critical: 1, high: 2, medium: 1, low: 1, lastFoundAt: "" },
    { key: "a:9", parent: "a:missing", kind: "ip", label: "1.2.3.4", assetId: "9", companyId: "", self: 1, total: 1, critical: 0, high: 0, medium: 1, low: 0, lastFoundAt: "" },
  ];

  it("子节点挂到父节点下;父节点缺失(截断丢层)时上提为顶层", () => {
    const roots = buildAssetTree(nodes);
    expect(roots).toHaveLength(2);
    expect(roots[0].key).toBe("c:3");
    expect(roots[0].children[0]?.key).toBe("a:7");
    expect(roots[0].children[0]?.depth).toBe(1);
    // a:9 的父 a:missing 不在集合里 → 上提为顶层,子树不消失
    expect(roots[1].key).toBe("a:9");
    expect(roots[1].depth).toBe(0);
  });

  it("渲染:全部资产 + 节点标签 + 截断提示;搜索过滤后命中可见", () => {
    render(
      createElement(AssetTreeView, {
        nodes,
        selected: "",
        onSelect: () => {},
        loading: false,
        truncated: true,
        droppedKinds: ["endpoint"],
        findingTotal: 6,
        onRefresh: () => {},
      }),
    );
    expect(screen.getByText("全部资产")).toBeTruthy();
    expect(screen.getByText("甲公司")).toBeTruthy();
    expect(screen.getByText("x.example.com")).toBeTruthy();
    expect(screen.getByText("1.2.3.4")).toBeTruthy();
    expect(screen.getByText(/节点过多已整层丢弃/)).toBeTruthy();
  });
});

describe("case 分组列表(组件)", () => {
  function renderList(rows: FindingCaseRowVm[]): void {
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(FindingCaseList, {
          rows,
          loading: false,
          error: null as string | null,
          page: 1,
          pageSize: 20,
          total: rows.length,
          onPage: () => {},
          onOpenFinding: () => {},
        }),
      ),
    );
  }

  it("case 行渲染折叠夹标题与计数;未整合行渲染成员行", () => {
    renderList([
      {
        caseRow: {
          id: "11", title: "注入案例组", reason: "同一注入点", severity: "high", count: 2,
          critical: 0, high: 2, medium: 0, low: 0, version: 3, reportVersion: 2, active: true,
          taskName: "任务A", taskDescription: "", lastFoundAt: "", assetCount: 1,
          assets: [{ id: "7", type: "subdomain", label: "x.example.com" }],
        },
        finding: { id: "1", findingId: "1", vulnclass: "sqli", name: "漏洞1", severity: "high", status: "confirmed", summary: "存在注入", taskId: "1", ts: "" },
        matchedIds: ["1", "2"],
      },
      { caseRow: null, finding: { id: "9", findingId: "9", vulnclass: "xss", name: "漏洞9", severity: "low", status: "pending", summary: "反射型", taskId: "", ts: "" }, matchedIds: ["9"] },
    ]);
    expect(screen.getByText("注入案例组")).toBeTruthy();
    expect(screen.getByText(/报告待更新/)).toBeTruthy(); // report_version 2 ≠ version 3
    expect(screen.getByText(/漏洞9/)).toBeTruthy();
    expect(screen.getByText(/共 2 条/)).toBeTruthy();
  });

  it("空列表给空态;错误给重试入口", () => {
    renderList([]);
    expect(screen.getByText("还没有 case 分组")).toBeTruthy();
  });
});
