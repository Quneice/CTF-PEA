// @vitest-environment jsdom
// Task 14:漏洞详情页 store/组件契约测试。
// server 契约已 grep 核实(server/server.go getFinding/patchFinding/generateFindingReport):
// - GET  /api/exploration/findings/{id}[?context_task=] → FindingDTO(id/finding_id/case_id/vulnclass/
//   name/severity/status/summary/evidence/report/report_stale/report_conversation_id/traffic_count/
//   evidence_version/report_evidence_version/task_id/task_description/source_task_id/inherited/assets/ts)
// - PATCH /api/exploration/findings/{id} body {status?|severity?} → 更新后的 FindingDTO
// - POST /api/exploration/findings/{id}/generate-report body {} → 202
//   {queued,agent_key,finding_id,finding_node_id,conversation_id}(异步:reporter 落库后 report 才有值)
// 组件契约(AutoChat/lineage 空态/生成报告延迟 reload 取消)在本文件一并覆盖。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { setApiBase, setApiToken } from "../../lib/api";
import { useFindingDetailStore } from "../useFindingDetailStore";
import {
  parseReproductionSteps,
  reportSection,
  usesStructuredReproduction,
} from "../../components/finding/FindingReproductionPanel";
import FindingAutoChat from "../../components/finding/FindingAutoChat";
import FindingDetailPage, { FindingLineageView } from "../../pages/FindingDetailPage";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function detailDto(extra: Record<string, unknown> = {}) {
  return {
    id: "42",
    finding_id: "42",
    case_id: "7",
    vulnclass: "sqli",
    name: "联合注入",
    severity: "high",
    status: "confirmed",
    summary: "存在布尔盲注",
    evidence: "payload: id=1' and 1=1",
    report: "## 复现步骤",
    report_stale: true,
    report_conversation_id: 88,
    traffic_count: 3,
    evidence_version: 5,
    report_evidence_version: 4,
    task_id: "9",
    task_description: "门户站点渗透",
    source_task_id: "9",
    inherited: true,
    assets: [{ id: "3", type: "endpoint", label: "GET /item?id=1", ip: "8.145.57.62", port: 443 }],
    ts: "2026-11-22T08:00:00Z",
    ...extra,
  };
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken(null);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useFindingDetailStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useFindingDetailStore.load", () => {
  it("GET /exploration/findings/{id} 并映射 camelCase VM", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:18787/api/exploration/findings/42");
      return Promise.resolve(jsonResponse(200, detailDto()));
    });
    await useFindingDetailStore.getState().load("42");
    const s = useFindingDetailStore.getState();
    expect(s.loading).toBe(false);
    expect(s.loaded).toBe(true);
    expect(s.error).toBeNull();
    expect(s.finding).toMatchObject({
      id: "42",
      findingId: "42",
      caseId: "7",
      vulnClass: "sqli",
      name: "联合注入",
      severity: "high",
      status: "confirmed",
      summary: "存在布尔盲注",
      evidence: "payload: id=1' and 1=1",
      report: "## 复现步骤",
      reportStale: true,
      reportConversationId: 88,
      trafficCount: 3,
      evidenceVersion: 5,
      reportEvidenceVersion: 4,
      taskId: "9",
      taskDescription: "门户站点渗透",
      sourceTaskId: "9",
      inherited: true,
      ts: "2026-11-22T08:00:00Z",
    });
    expect(s.finding?.assets).toEqual([
      { id: "3", type: "endpoint", label: "GET /item?id=1", ip: "8.145.57.62", port: 443 },
    ]);
  });

  it("带 contextTask 时请求追加 ?context_task=", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:18787/api/exploration/findings/42?context_task=9");
      return Promise.resolve(jsonResponse(200, detailDto()));
    });
    await useFindingDetailStore.getState().load("42", "9");
    expect(useFindingDetailStore.getState().finding?.sourceTaskId).toBe("9");
  });

  it("404 → error 置文案、finding 为 null、loaded 完成", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "finding not found", code: "http_404" }));
    await useFindingDetailStore.getState().load("999");
    const s = useFindingDetailStore.getState();
    expect(s.finding).toBeNull();
    expect(s.loaded).toBe(true);
    expect(s.loading).toBe(false);
    expect(s.error).toBe("finding not found");
  });
});

describe("useFindingDetailStore.patch", () => {
  it("PATCH body {status} 并把更新后的 DTO 回写 finding", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/exploration/findings/42") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailDto()));
      }
      if (url.endsWith("/api/exploration/findings/42") && method === "PATCH") {
        expect(JSON.parse(String(init?.body))).toEqual({ status: "fixed" });
        return Promise.resolve(jsonResponse(200, detailDto({ status: "fixed", report_stale: false })));
      }
      return Promise.reject(new TypeError("unexpected " + url + " " + method));
    });
    await useFindingDetailStore.getState().load("42");
    const updated = await useFindingDetailStore.getState().patch("42", { status: "fixed" });
    expect(updated?.status).toBe("fixed");
    expect(useFindingDetailStore.getState().finding?.status).toBe("fixed");
    expect(useFindingDetailStore.getState().finding?.reportStale).toBe(false);
    expect(useFindingDetailStore.getState().patchError).toBeNull();
  });

  it("缺 id 或全空 body → 不发请求返回 null", async () => {
    expect(await useFindingDetailStore.getState().patch("", { status: "fixed" })).toBeNull();
    expect(await useFindingDetailStore.getState().patch("42", {})).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("失败 → 返回 null 且 patchError 置服务端文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "bad status: nope", code: "http_400" }));
    const updated = await useFindingDetailStore.getState().patch("42", { status: "nope" });
    expect(updated).toBeNull();
    expect(useFindingDetailStore.getState().patchError).toBe("bad status: nope");
  });
});

describe("useFindingDetailStore.generateReport", () => {
  it("POST generate-report 并取回 conversation_id", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/findings/42/generate-report") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(202, { queued: true, agent_key: "reporter", finding_id: 42, finding_node_id: 5, conversation_id: 77 }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const convId = await useFindingDetailStore.getState().generateReport("42");
    expect(convId).toBe(77);
    const s = useFindingDetailStore.getState();
    expect(s.generating).toBe(false);
    expect(s.generateError).toBeNull();
    expect(s.reportConversationId).toBe(77);
  });

  it("409(报告 Agent 未启用)→ 返回 null 且 generateError 置文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "报告 Agent 未启用，请在 Agent 管理中启用 reporter", code: "http_409" }));
    const convId = await useFindingDetailStore.getState().generateReport("42");
    expect(convId).toBeNull();
    expect(useFindingDetailStore.getState().generateError).toBe("报告 Agent 未启用，请在 Agent 管理中启用 reporter");
    expect(useFindingDetailStore.getState().generating).toBe(false);
  });
});

describe("FindingReproductionPanel 报告解析", () => {
  const structured = [
    "# SQL 注入报告",
    "## 概述",
    "参数 id 未做过滤。",
    "## 复现步骤",
    "### 步骤 1.构造payload",
    "```http",
    "GET /item?id=1' HTTP/1.1",
    "```",
    "发送畸形请求。",
    "步骤 2、验证回显",
    "页面出现报错信息。",
    "## 根因分析",
    "拼接 SQL。",
    "## 修复建议",
    "参数化查询。",
  ].join("\n");

  it("usesStructuredReproduction:有复现步骤标题+步骤编号才判定结构化", () => {
    expect(usesStructuredReproduction(structured)).toBe(true);
    expect(usesStructuredReproduction("## 概述\n普通报告,没有步骤编号")).toBe(false);
  });

  it("parseReproductionSteps:按步骤编号切分并剥离报文代码块", () => {
    const steps = parseReproductionSteps(structured, "fallback evidence");
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ number: 1, title: "构造payload" });
    expect(steps[0].body).not.toContain("GET /item");
    expect(steps[0].body).toContain("发送畸形请求。");
    expect(steps[1]).toMatchObject({ number: 2, title: "验证回显" });
    expect(steps[1].body).toContain("页面出现报错信息。");
  });

  it("无结构化步骤时回退单步,body 用 evidence", () => {
    const steps = parseReproductionSteps("## 概述\n没有步骤", "原始证据文本");
    expect(steps).toHaveLength(1);
    expect(steps[0].number).toBe(1);
    expect(steps[0].body).toBe("原始证据文本");
  });

  it("reportSection 提取指定章节", () => {
    expect(reportSection(structured, ["概述"])).toBe("参数 id 未做过滤。");
    expect(reportSection(structured, ["根因分析"])).toBe("拼接 SQL。");
    expect(reportSection(structured, ["最终结果"])).toBe("");
  });

  it("有复现章节但无编号步骤 → 整段作为单步(标题「复现过程」)", () => {
    const noNumbered = "## 复现步骤\n先打开登录页,再提交畸形凭证,观察响应差异。";
    const steps = parseReproductionSteps(noNumbered, "fallback");
    expect(steps).toHaveLength(1);
    expect(steps[0].number).toBe(1);
    expect(steps[0].title).toBe("复现过程");
    expect(steps[0].body).toContain("先打开登录页");
    expect(steps[0].body).not.toContain("fallback");
  });
});

describe("FindingAutoChat 会话恢复", () => {
  const STORAGE_KEY = "ctf-pentest.finding.auto-conversation.42";
  // jsdom 沙箱源无 localStorage,沿 authFlow 约定 stub globalThis.localStorage(组件同口径读取)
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
    storageMock.clear();
    vi.stubGlobal("localStorage", storageMock);
  });
  function mockConversations(opts: { messagesStatus: number; messagesError: string }) {
    let created = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/api/conversations/55/messages") && method === "GET") {
        return Promise.resolve(jsonResponse(opts.messagesStatus, { error: opts.messagesError, code: `http_${opts.messagesStatus}` }));
      }
      if (url === "http://127.0.0.1:18787/api/conversations" && method === "POST") {
        created += 1;
        return Promise.resolve(jsonResponse(200, { id: 77, agent_key: "auto", title: "漏洞 #42 · T" }));
      }
      if (url === "http://127.0.0.1:18787/api/conversations" && method === "GET") {
        return Promise.resolve(jsonResponse(200, { conversations: [] }));
      }
      if (url.includes("/api/conversations/77/messages") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url + " " + method));
    });
    return () => created;
  }

  it("恢复的会话 404(ApiError.status)→ 清 localStorage 回新建(POST /api/conversations)", async () => {
    storageMock.setItem(STORAGE_KEY, "55");
    const createdCount = mockConversations({ messagesStatus: 404, messagesError: "conversation not found" });
    render(createElement(FindingAutoChat, { findingId: "42", findingTitle: "T", open: true, onOpenChange: () => undefined }));
    await waitFor(() => expect(createdCount()).toBe(1));
    expect(storageMock.getItem(STORAGE_KEY)).toBe("77");
  });

  it("恢复的会话非 404 错误 → 保留会话与缓存,不触发新建", async () => {
    storageMock.setItem(STORAGE_KEY, "55");
    const createdCount = mockConversations({ messagesStatus: 500, messagesError: "后端不可用" });
    render(createElement(FindingAutoChat, { findingId: "42", findingTitle: "T", open: true, onOpenChange: () => undefined }));
    await waitFor(() => {
      const polled = fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/conversations/55/messages"));
      expect(polled).toBe(true);
    });
    // 微任务冲刷后:无 POST 新建,缓存键未清
    await Promise.resolve();
    await Promise.resolve();
    expect(createdCount()).toBe(0);
    expect(storageMock.getItem(STORAGE_KEY)).toBe("55");
  });
});

describe("FindingLineageView lineage 空态", () => {
  it("loadLineage 失败返回 null → 「暂无攻击链路」空态,不渲染画布", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "finding not found", code: "http_404" }));
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(FindingLineageView, { findingId: "42" }),
      ),
    );
    await waitFor(() => expect(screen.getByText("暂无攻击链路")).toBeTruthy());
    expect(screen.getByText(/没有可回溯的探索节点/)).toBeTruthy();
    // 空态分支不出现 React Flow 画布(无 graph 图例)
    expect(screen.queryByText("意图")).toBeNull();
  });
});

describe("FindingDetailPage 生成报告延迟 reload", () => {
  function detailDtoFor(id: string) {
    return detailDto({ id, finding_id: id, case_id: "", report: "", report_stale: false, inherited: false, report_conversation_id: 5 });
  }

  it("生成报告排队后切漏洞:挂起中的 2s reload 被取消,不再触发旧 id 请求", async () => {
    vi.useFakeTimers();
    try {
      const detailGets: string[] = [];
      fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "GET" && /\/api\/exploration\/findings\/\d+$/.test(url)) {
          detailGets.push(url);
          const id = url.endsWith("/1") ? "1" : "2";
          return Promise.resolve(jsonResponse(200, detailDtoFor(id)));
        }
        if (method === "POST" && url.endsWith("/api/exploration/findings/1/generate-report")) {
          return Promise.resolve(jsonResponse(202, { queued: true, agent_key: "reporter", finding_id: 1, finding_node_id: 3, conversation_id: 9 }));
        }
        if (url.includes("/traffic")) return Promise.resolve(jsonResponse(200, { bindings: [], version: 0, evidence_version: 0 }));
        if (url.endsWith("/retests")) return Promise.resolve(jsonResponse(200, { retests: [] }));
        if (url.includes("retests/active")) return Promise.resolve(jsonResponse(200, { items: [] }));
        return Promise.resolve(jsonResponse(200, {}));
      });
      // 同一路由内切 id(navigate),复现真实 SPA 场景(组件实例保留、effect cleanup 执行)
      function Go({ to }: { to: string }) {
        const nav = useNavigate();
        return createElement("button", { type: "button", onClick: () => nav(to) }, "go-2");
      }
      render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/findings/detail?id=1"] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/findings/detail", element: createElement(FindingDetailPage) }),
          ),
          createElement(Go, { to: "/findings/detail?id=2" }),
        ),
      );
      await vi.advanceTimersByTimeAsync(0); // 初始 load 落地
      const initialCalls = detailGets.filter((u) => u.endsWith("/1")).length;
      expect(initialCalls).toBeGreaterThan(0);

      fireEvent.click(screen.getByText("生成报告"));
      await vi.advanceTimersByTimeAsync(0); // POST 落地,2s reload 挂起

      fireEvent.click(screen.getByText("go-2")); // 切到漏洞 2:cleanup 应清掉挂起 timer
      await vi.advanceTimersByTimeAsync(3000);
      const callsAfterSwitch = detailGets.filter((u) => u.endsWith("/1")).length;
      expect(callsAfterSwitch).toBe(initialCalls); // 旧 id 不再被 reload
      expect(detailGets.some((u) => u.endsWith("/2"))).toBe(true); // 新 id 已加载
    } finally {
      vi.useRealTimers();
    }
  });
});
