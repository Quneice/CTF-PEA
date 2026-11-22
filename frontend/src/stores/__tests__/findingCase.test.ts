// @vitest-environment jsdom
// Task 14:漏洞归并 case 页 store/组件契约测试。
// server 契约已 grep 核实(server/server.go 939-944 路由、server/finding_cases.go):
// - GET    /api/exploration/finding-cases/{id}[?context_task=] → {case: FindingCase, events: FindingCaseEvent[]}
//   (FindingCase 含 report/severity_reason/version/report_version/active/count/critical/high/medium/low)
// - GET    /api/exploration/finding-cases/{id}/members?page&limit[&context_task=] → {items: FindingDTO[], total, page, page_size}
// - DELETE /api/exploration/finding-cases/{id}/members/{fid} body {reason}(缺省"人工移出归并组") → {ok:true}
// - POST   /api/exploration/finding-case-review[?context_task=] body {case_id} → 202 {runs:[{conversation_id,task_id}]}
//   (server 无 /regenerate 路由;上游 regenerateFindingCase 即该端点带 case_id,Ruling-3 按实际注册对接)
// 组件契约(5s 轮询沿上游间隔,卸载清理)在本文件一并覆盖。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { setApiBase, setApiToken } from "../../lib/api";
import { useFindingCaseStore } from "../useFindingCaseStore";
import FindingCasePage from "../../pages/FindingCasePage";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function caseDto(extra: Record<string, unknown> = {}) {
  return {
    id: "11",
    task_id: "9",
    title: "注入案例组",
    reason: "同一注入点同一根因",
    severity: "high",
    severity_reason: "已验证拖库",
    report: "## 统一报告\n内容",
    version: 4,
    report_version: 3,
    active: true,
    count: 2,
    critical: 0,
    high: 2,
    medium: 0,
    low: 0,
    created_at: "2026-11-22T08:00:00Z",
    ...extra,
  };
}

function memberDto(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    finding_id: id,
    vulnclass: "sqli",
    name: `漏洞${id}`,
    severity: "high",
    status: "confirmed",
    summary: "存在注入",
    task_id: "9",
    ts: "2026-11-21T08:00:00Z",
    ...extra,
  };
}

function mockCaseServer(opts: { caseStatus?: number; membersTotal?: number } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/exploration/finding-cases/11/members")) {
      const total = opts.membersTotal ?? 2;
      return Promise.resolve(
        jsonResponse(200, {
          items: [memberDto("3"), memberDto("4")].slice(0, total),
          total,
          page: 1,
          page_size: 100,
        }),
      );
    }
    if (url.endsWith("/api/exploration/finding-cases/11") && (init?.method ?? "GET") === "GET") {
      if (opts.caseStatus != null) return Promise.resolve(jsonResponse(opts.caseStatus, { error: "漏洞组不存在", code: "http_404" }));
      return Promise.resolve(
        jsonResponse(200, {
          case: caseDto(),
          events: [
            {
              id: "1",
              action: "merge",
              actor: "reporter",
              reason: "同一注入点",
              finding_ids: [3, 4],
              created_at: "2026-11-22T08:00:00Z",
            },
          ],
        }),
      );
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken(null);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useFindingCaseStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useFindingCaseStore.load", () => {
  it("并发拉 case 详情 + 成员列表并映射 camelCase", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11");
    const s = useFindingCaseStore.getState();
    expect(s.loading).toBe(false);
    expect(s.loaded).toBe(true);
    expect(s.error).toBeNull();
    expect(s.detail).toMatchObject({
      id: "11",
      taskId: "9",
      title: "注入案例组",
      reason: "同一注入点同一根因",
      severity: "high",
      severityReason: "已验证拖库",
      report: "## 统一报告\n内容",
      version: 4,
      reportVersion: 3,
      active: true,
      count: 2,
      high: 2,
    });
    expect(s.events).toEqual([
      { id: "1", action: "merge", actor: "reporter", reason: "同一注入点", findingIds: ["3", "4"], createdAt: "2026-11-22T08:00:00Z" },
    ]);
    expect(s.members.map((m) => m.findingId)).toEqual(["3", "4"]);
    expect(s.membersTotal).toBe(2);
    expect(s.membersLoading).toBe(false);
  });

  it("带 contextTask 时 case 与 members 请求都追加 ?context_task=", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11", "9");
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).toContain("http://127.0.0.1:18787/api/exploration/finding-cases/11?context_task=9");
    expect(urls).toContain(
      "http://127.0.0.1:18787/api/exploration/finding-cases/11/members?page=1&limit=100&context_task=9",
    );
  });

  it("case 404 → error 置文案、detail 为 null", async () => {
    mockCaseServer({ caseStatus: 404 });
    await useFindingCaseStore.getState().load("11");
    const s = useFindingCaseStore.getState();
    expect(s.detail).toBeNull();
    expect(s.loaded).toBe(true);
    expect(s.error).toBe("漏洞组不存在");
  });
});

describe("useFindingCaseStore.removeMember", () => {
  it("DELETE members/{fid} body {reason} 后刷新 case+members", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11");
    fetchMock.mockClear();
    mockCaseServer({ membersTotal: 1 });
    const deletes: { url: string; body: unknown }[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/finding-cases/11/members/4") && init?.method === "DELETE") {
        deletes.push({ url, body: JSON.parse(String(init?.body)) });
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.includes("/api/exploration/finding-cases/11/members")) {
        return Promise.resolve(jsonResponse(200, { items: [memberDto("3")], total: 1, page: 1, page_size: 100 }));
      }
      if (url.endsWith("/api/exploration/finding-cases/11")) {
        return Promise.resolve(jsonResponse(200, { case: caseDto({ count: 1, high: 1 }), events: [] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingCaseStore.getState().removeMember("11", "4", { reason: "人工撤销归并" });
    expect(ok).toBe(true);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].body).toEqual({ reason: "人工撤销归并" });
    const s = useFindingCaseStore.getState();
    expect(s.removing).toBe(false);
    expect(s.removeError).toBeNull();
    expect(s.members.map((m) => m.findingId)).toEqual(["3"]);
    expect(s.detail?.count).toBe(1);
  });

  it("缺省 reason 落「人工移出归并组」", async () => {
    let body: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/finding-cases/11/members/3") && init?.method === "DELETE") {
        body = JSON.parse(String(init.body));
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.includes("/members")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 100 }));
      }
      return Promise.resolve(jsonResponse(200, { case: caseDto({ count: 1 }), events: [] }));
    });
    const ok = await useFindingCaseStore.getState().removeMember("11", "3");
    expect(ok).toBe(true);
    expect(body).toEqual({ reason: "人工移出归并组" });
  });

  it("409 冲突 → 返回 false 且 removeError 置文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "归并组已更新,请刷新后重试", code: "http_409" }));
    const ok = await useFindingCaseStore.getState().removeMember("11", "4");
    expect(ok).toBe(false);
    expect(useFindingCaseStore.getState().removeError).toBe("归并组已更新,请刷新后重试");
    expect(useFindingCaseStore.getState().removing).toBe(false);
  });
});

describe("useFindingCaseStore.regenerate", () => {
  it("POST /finding-case-review body {case_id} 并带 context_task 查询参数", async () => {
    let body: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:18787/api/exploration/finding-case-review?context_task=9");
      expect(init?.method).toBe("POST");
      body = JSON.parse(String(init?.body));
      return Promise.resolve(jsonResponse(202, { runs: [{ conversation_id: 5, task_id: "9" }] }));
    });
    const ok = await useFindingCaseStore.getState().regenerate("11", "9");
    expect(ok).toBe(true);
    expect(body).toEqual({ case_id: "11" });
    expect(useFindingCaseStore.getState().regenerating).toBe(false);
    expect(useFindingCaseStore.getState().regenerateError).toBeNull();
  });

  it("无 contextTask 时不带查询串", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      expect(String(input)).toBe("http://127.0.0.1:18787/api/exploration/finding-case-review");
      return Promise.resolve(jsonResponse(202, { runs: [] }));
    });
    expect(await useFindingCaseStore.getState().regenerate("11")).toBe(true);
  });

  it("409 → 返回 false 且 regenerateError 置文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "报告 Agent 未启用或模型不可用", code: "http_409" }));
    const ok = await useFindingCaseStore.getState().regenerate("11");
    expect(ok).toBe(false);
    expect(useFindingCaseStore.getState().regenerateError).toBe("报告 Agent 未启用或模型不可用");
  });
});

describe("reset", () => {
  it("复位全部状态", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11");
    useFindingCaseStore.getState().reset();
    const s = useFindingCaseStore.getState();
    expect(s.detail).toBeNull();
    expect(s.events).toEqual([]);
    expect(s.members).toEqual([]);
    expect(s.loaded).toBe(false);
    expect(s.caseId).toBeNull();
  });
});

describe("removeMembers 批量移出", () => {
  it("逐个 DELETE 后统一刷新一次(避免 N×2 请求闪烁);任一失败即停", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11");
    fetchMock.mockClear();
    const order: string[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "DELETE") {
        order.push(`D${url.slice(-1)}`);
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.includes("/members")) {
        order.push("M");
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 100 }));
      }
      order.push("C");
      return Promise.resolve(jsonResponse(200, { case: caseDto({ count: 0, high: 0 }), events: [] }));
    });
    const ok = await useFindingCaseStore.getState().removeMembers("11", ["4", "5"], { reason: "人工撤销归并" });
    expect(ok).toBe(true);
    expect(order).toEqual(["D4", "D5", "C", "M"]);
    const s = useFindingCaseStore.getState();
    expect(s.removing).toBe(false);
    expect(s.removeError).toBeNull();
    expect(s.members).toEqual([]);
  });

  it("批量中途中断:返回 false 且不触发刷新", async () => {
    mockCaseServer();
    await useFindingCaseStore.getState().load("11");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "DELETE" && url.endsWith("/members/5")) {
        return Promise.resolve(jsonResponse(409, { error: "归并组已更新,请刷新后重试", code: "http_409" }));
      }
      if (method === "DELETE") return Promise.resolve(jsonResponse(200, { ok: true }));
      if (url.includes("/members")) return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 100 }));
      return Promise.resolve(jsonResponse(200, { case: caseDto(), events: [] }));
    });
    const ok = await useFindingCaseStore.getState().removeMembers("11", ["4", "5"]);
    expect(ok).toBe(false);
    expect(useFindingCaseStore.getState().removeError).toBe("归并组已更新,请刷新后重试");
    // 失败后无刷新请求
    const refreshed = fetchMock.mock.calls.filter((c) => (String(c[0]).includes("/members") && (c[1]?.method ?? "GET") === "GET"));
    expect(refreshed).toHaveLength(0);
  });
});

describe("FindingCasePage 轮询", () => {
  it("case 详情每 5s 重拉(上游同间隔),卸载后停止", async () => {
    vi.useFakeTimers();
    try {
      let caseGets = 0;
      fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/exploration/finding-cases/11") && method === "GET") {
          caseGets += 1;
          return Promise.resolve(jsonResponse(200, { case: caseDto(), events: [] }));
        }
        if (url.includes("/api/exploration/finding-cases/11/members")) {
          return Promise.resolve(jsonResponse(200, { items: [memberDto("3")], total: 1, page: 1, page_size: 100 }));
        }
        return Promise.reject(new TypeError("unexpected " + url));
      });
      const { unmount } = render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/findings/case?id=11"] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/findings/case", element: createElement(FindingCasePage) }),
          ),
        ),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(caseGets).toBe(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(caseGets).toBe(2);
      await vi.advanceTimersByTimeAsync(5000);
      expect(caseGets).toBe(3);
      unmount();
      await vi.advanceTimersByTimeAsync(15000);
      expect(caseGets).toBe(3); // 卸载后不再轮询
    } finally {
      vi.useRealTimers();
    }
  });
});
