// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ApprovalRecords from "../ApprovalRecords";
import ApprovalDetail from "../ApprovalDetail";
import InterceptTab from "@/components/task/InterceptTab";
import { useApprovalsStore } from "@/stores/useApprovalsStore";
import type { InterceptHistory } from "@/lib/types";

// 组件冒烟:三视图接线 + decide 二次确认(敏感操作不经确认不发 POST)+ 详情/回放展开。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 12,
    rule_id: null,
    conversation_id: 33,
    task_id: "7",
    agent_name: "mainagent",
    tool_name: "bash",
    tool_input: { command: "id" },
    status: "pending",
    decision_source: "",
    reason: "需要人工确认",
    decided_at: null,
    created_at: "2026-11-22T10:00:00+08:00",
    ...overrides,
  };
}

function approvalBody(overrides: Record<string, unknown> = {}) {
  return {
    ...pendingRow({ id: 5, status: "allowed", decided_at: "2026-11-22T10:05:00+08:00" }),
    conv_title: "目标会话",
    conv_agent_key: "mainagent",
    rule_name: "",
    ...overrides,
  };
}

function renderNode(node: React.ReactElement) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useApprovalsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** 组件测试用的 camelCase 行(pending 形)。 */
function mappedRow(overrides: Partial<InterceptHistory> = {}): InterceptHistory {
  return {
    id: 5,
    agentName: "mainagent",
    toolName: "bash",
    toolInput: { command: "id" },
    status: "pending",
    decisionSource: "",
    reason: "需要人工确认",
    createdAt: "2026-11-22T10:00:00+08:00",
    convTitle: "目标会话",
    convAgentKey: "mainagent",
    ruleName: "",
    ...overrides,
  };
}

describe("ApprovalRecords(审批域组件)", () => {
  it("taskId 传入 → 默认任务域视图,三个 tab 齐全且列表走任务域端点", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [] }));
      if (url.startsWith("/api/intercept/task/7")) {
        return Promise.resolve(jsonResponse(200, { items: [approvalBody()], total: 1, page: 1, page_size: 20 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    renderNode(<InterceptTab taskId="7" />);
    expect(screen.getByRole("tab", { name: "待审批" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "审批历史" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "任务域记录" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "任务域记录" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("bash")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/intercept/task/7?"))).toBe(true);
  });

  it("待审批放行:先弹确认框,确认后才 POST {decision:'allowed'}", async () => {
    let decideBody: unknown = null;
    let pendingCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/intercept/pending/12/decide" && init?.method === "POST") {
        decideBody = JSON.parse(String(init.body));
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url === "/api/intercept/pending") {
        pendingCalls++;
        return Promise.resolve(jsonResponse(200, { pending: pendingCalls === 1 ? [pendingRow()] : [] }));
      }
      if (url.startsWith("/api/intercept/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    renderNode(<ApprovalRecords />);
    expect(await screen.findByText("bash")).toBeTruthy();
    // 默认待审批视图:操作列有 放行/拒绝
    fireEvent.click(screen.getByRole("button", { name: "放行" }));
    // 确认框先出现,且尚未发 POST
    expect(await screen.findByText("确认放行工具调用")).toBeTruthy();
    expect(decideBody).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(decideBody).toEqual({ decision: "allowed" }));
    // 决策后 server 重拉待审批(此时为空)→ 操作行消失
    await waitFor(() => expect(screen.queryByRole("button", { name: "放行" })).toBeNull());
    expect(useApprovalsStore.getState().pending).toHaveLength(0);
  });

  it("拒绝确认框为危险色文案,取消不发请求", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [pendingRow()] }));
      if (url.startsWith("/api/intercept/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    renderNode(<ApprovalRecords />);
    expect(await screen.findByText("bash")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(await screen.findByText("确认拒绝工具调用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByText("确认拒绝工具调用")).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith("/decide"))).toBe(false);
  });

  it("历史视图行展开 → 详情(工具参数/审查分区)+ 执行回放区块", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [] }));
      if (url.startsWith("/api/intercept/history?")) {
        return Promise.resolve(jsonResponse(200, { items: [approvalBody()], total: 1, page: 1, page_size: 20 }));
      }
      if (url === "/api/intercept/history/5") {
        return Promise.resolve(
          jsonResponse(200, {
            ...approvalBody(),
            audit: {
              correlation: "exact",
              input_digest: "abc",
              user_message: "帮我查一下",
              context: [],
              captured_at: "2026-11-22T09:59:00+08:00",
              initial_action: "ask",
              initial_reason: "无规则命中",
              execution_status: "succeeded",
              output: "uid=0(root)",
            },
          }),
        );
      }
      if (url.startsWith("/api/intercept/history/5/execution")) {
        return Promise.resolve(
          jsonResponse(200, {
            conversation_id: 33,
            task_id: null,
            session: "main:0",
            seq: 41,
            items: [
              {
                seq: 41,
                worker: "mainagent",
                ts: "2026-11-22T10:00:00+08:00",
                kind: "tool_use",
                tool: "bash",
                tool_use_id: "tu_1",
                is_error: false,
                summary: "执行命令",
                detail: '{"command":"id"}',
              },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    renderNode(<ApprovalRecords />);
    fireEvent.click(screen.getByRole("tab", { name: "审批历史" }));
    const row = await screen.findByText("bash");
    fireEvent.click(row);
    // 详情分区 + 快照 + 回放
    expect(await screen.findByText("工具参数(mainagent)")).toBeTruthy();
    expect(await screen.findByText("执行回放")).toBeTruthy();
    expect(await screen.findByText(/审查快照/)).toBeTruthy();
    expect(await screen.findByText("uid=0(root)")).toBeTruthy();
    expect(await screen.findByText("工具调用")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u) === "/api/intercept/history/5")).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/intercept/history/5/execution"))).toBe(true);
  });

  it("5s 轮询(沿用上游间隔):pending+列表静默重拉,卸载后停止", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [pendingRow()] }));
        if (url.startsWith("/api/intercept/history")) {
          return Promise.resolve(jsonResponse(200, { items: [approvalBody()], total: 1, page: 1, page_size: 20 }));
        }
        return Promise.reject(new TypeError("unexpected " + url));
      });
      const { unmount } = renderNode(<ApprovalRecords />);
      const pendingCalls = () => fetchMock.mock.calls.filter(([u]) => String(u) === "/api/intercept/pending").length;
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingCalls()).toBe(1); // 挂载初始加载
      await vi.advanceTimersByTimeAsync(5000);
      expect(pendingCalls()).toBe(2); // 一轮轮询(pending + 列表各一次)
      expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/intercept/history")).length).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(10000);
      expect(pendingCalls()).toBe(4); // 再两轮
      unmount();
      await vi.advanceTimersByTimeAsync(20000);
      expect(pendingCalls()).toBe(4); // 卸载清理后不再拉
    } finally {
      vi.useRealTimers();
    }
  });

  it("ApprovalDetail 条件轮询:pending 5s 自续,终态(allowed+succeeded)停止", async () => {
    vi.useFakeTimers();
    try {
      let detailCalls = 0;
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/intercept/history/5") {
          detailCalls++;
          if (detailCalls === 1) {
            return Promise.resolve(
              jsonResponse(200, {
                ...approvalBody(),
                status: "pending",
                audit: { correlation: "exact", input_digest: "abc", initial_action: "ask", initial_reason: "x", execution_status: "not_started" },
              }),
            );
          }
          return Promise.resolve(
            jsonResponse(200, {
              ...approvalBody(),
              audit: { correlation: "exact", input_digest: "abc", initial_action: "ask", initial_reason: "x", execution_status: "succeeded" },
            }),
          );
        }
        return Promise.reject(new TypeError("unexpected " + url));
      });
      renderNode(<ApprovalDetail row={mappedRow()} />);
      await vi.advanceTimersByTimeAsync(0);
      expect(detailCalls).toBe(1); // 挂载拉详情
      await vi.advanceTimersByTimeAsync(5000);
      expect(detailCalls).toBe(2); // pending → 5s 自续
      await vi.advanceTimersByTimeAsync(15000);
      expect(detailCalls).toBe(2); // 已到终态 → 不再续
    } finally {
      vi.useRealTimers();
    }
  });

  it("ApprovalDetail 放行后 awaiting_result 继续轮询到执行结果回", async () => {
    vi.useFakeTimers();
    try {
      let detailCalls = 0;
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/intercept/history/6") {
          detailCalls++;
          return Promise.resolve(
            jsonResponse(200, {
              ...approvalBody({ id: 6 }),
              status: "allowed",
              audit: { correlation: "exact", input_digest: "abc", initial_action: "ask", initial_reason: "x", execution_status: "awaiting_result" },
            }),
          );
        }
        return Promise.reject(new TypeError("unexpected " + url));
      });
      renderNode(<ApprovalDetail row={mappedRow({ id: 6, status: "allowed" })} />);
      await vi.advanceTimersByTimeAsync(0);
      expect(detailCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(detailCalls).toBe(2); // awaiting_result → 续拉
      await vi.advanceTimersByTimeAsync(5000);
      expect(detailCalls).toBe(3); // 仍 awaiting_result → 再续
    } finally {
      vi.useRealTimers();
    }
  });
});
