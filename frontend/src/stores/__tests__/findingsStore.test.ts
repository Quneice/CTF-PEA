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
    query: "",
    loading: false,
    error: null,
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
    useFindingsStore.setState({ severityFilter: "high", statusFilter: "confirmed", query: "注入" });
    await useFindingsStore.getState().load();
    const url = lastUrl();
    expect(url).toContain("severity=high");
    expect(url).toContain("status=confirmed");
    expect(url).toContain("q=" + encodeURIComponent("注入"));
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
