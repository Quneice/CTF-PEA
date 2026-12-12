import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase } from "../../lib/api";
import { useFindingsStore } from "../useFindingsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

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
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useFindingsStore.setState({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    severityFilter: "",
    statusFilter: "",
    vulnclassFilter: "",
    companyFilter: 0,
    companies: [],
    query: "",
    dateFrom: "",
    dateTo: "",
    assetScope: "",
    taskIdFilter: "",
    view: "list",
    loading: false,
    error: null,
    patchError: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function lastUrl(): string {
  return String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]);
}

describe("useFindingsStore.load", () => {
  it("默认第一页 20 条 → GET /api/exploration/findings?page=1&limit=20", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { items: [finding("1"), finding("2")], total: 2, page: 1, page_size: 20 }),
    );
    await useFindingsStore.getState().load();
    expect(lastUrl()).toContain("/api/exploration/findings?page=1&limit=20");
    const s = useFindingsStore.getState();
    expect(s.items).toHaveLength(2);
    expect(s.total).toBe(2);
    expect(s.items[0].name).toBe("漏洞1");
    expect(s.loading).toBe(false);
  });

  it("筛选条件拼进查询串(空值省略)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
    useFindingsStore.setState({
      severityFilter: "high", statusFilter: "confirmed", vulnclassFilter: "sql-injection",
      companyFilter: 7, query: "注入",
    });
    await useFindingsStore.getState().load();
    const url = lastUrl();
    expect(url).toContain("severity=high");
    expect(url).toContain("status=confirmed");
    expect(url).toContain("vulnclass=sql-injection");
    expect(url).toContain("company_id=7");
    expect(url).toContain("q=" + encodeURIComponent("注入"));
  });

  it("loadCompanies 拉公司下拉选项(GET /api/companies 裸数组)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, [
      { id: 1, name: "甲公司" },
      { id: 2, name: "" },
    ]));
    await useFindingsStore.getState().loadCompanies();
    expect(useFindingsStore.getState().companies).toEqual([
      { id: 1, name: "甲公司" },
      { id: 2, name: "#2" },
    ]);
  });

  it("fetchFilteredIds 解析当前筛选下的全部漏洞 id,含资产树范围", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ids: [11, 12, 13] }));
    useFindingsStore.setState({
      vulnclassFilter: "poc-rce", view: "assetTree", assetScope: "a:7",
    });
    const ids = await useFindingsStore.getState().fetchFilteredIds();
    expect(ids).toEqual([11, 12, 13]);
    const url = lastUrl();
    expect(url).toContain("/api/exploration/findings/ids?");
    expect(url).toContain("vulnclass=poc-rce");
    expect(url).toContain("asset_scope=a%3A7");
  });

  it("batchPatch PATCH /findings/batch 带筛选串与 ids,返回 updated", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { updated: 2, matched: 2 }));
    useFindingsStore.setState({ vulnclassFilter: "poc-rce", severityFilter: "high" });
    const n = await useFindingsStore.getState().batchPatch({ ids: [11, 12], status: "confirmed" });
    expect(n).toBe(2);
    const call = fetchMock.mock.calls[0];
    expect(String(call[0])).toContain("/api/exploration/findings/batch?");
    expect(String(call[0])).toContain("vulnclass=poc-rce");
    expect(call[1]?.method).toBe("PATCH");
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: [11, 12], status: "confirmed" });
  });

  it("batchPatch 失败 → patchError 并返回 null", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "bad status: nope" }));
    const n = await useFindingsStore.getState().batchPatch({ ids: [11], status: "nope" });
    expect(n).toBeNull();
    expect(useFindingsStore.getState().patchError).toContain("bad status");
  });

  it("全部筛选为空时不带空参数", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
    await useFindingsStore.getState().load();
    expect(lastUrl()).toBe("http://127.0.0.1:18787/api/exploration/findings?page=1&limit=20");
  });

  it("setPage 翻页参数更新", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [], total: 41, page: 3, page_size: 20 }));
    useFindingsStore.setState({ page: 3 });
    await useFindingsStore.getState().load();
    expect(lastUrl()).toContain("page=3&limit=20");
  });

  it("裸数组返回(无分页包装)也能消费", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, [finding("9")]));
    await useFindingsStore.getState().load();
    expect(useFindingsStore.getState().items).toHaveLength(1);
    expect(useFindingsStore.getState().total).toBe(1);
  });

  it("服务端错误 → error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "internal" }));
    await useFindingsStore.getState().load();
    expect(useFindingsStore.getState().error).toBeTruthy();
    expect(useFindingsStore.getState().loading).toBe(false);
  });
});

describe("useFindingsStore.initFromParams", () => {
  it("解析 company 与 asset_scope,并切到资产树视图", () => {
    useFindingsStore.getState().initFromParams({ company: "5", asset_scope: "a:12" });
    const s = useFindingsStore.getState();
    expect(s.companyFilter).toBe(5);
    expect(s.assetScope).toBe("a:12");
    expect(s.page).toBe(1);
    // asset_scope 只在资产树视图生效 → 带它跳转时切到资产树视图,否则过滤会落空
    expect(s.view).toBe("assetTree");
  });

  it("非法/缺省值回退为不筛,且不改视图", () => {
    useFindingsStore.getState().initFromParams({ company: "abc" });
    let s = useFindingsStore.getState();
    expect(s.companyFilter).toBe(0);
    expect(s.assetScope).toBe("");
    expect(s.view).toBe("list");

    useFindingsStore.getState().initFromParams({});
    s = useFindingsStore.getState();
    expect(s.companyFilter).toBe(0);
    expect(s.assetScope).toBe("");
  });
});
