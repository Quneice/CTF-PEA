import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useApprovalsStore } from "../useApprovalsStore";

// 审批域 store 契约(server/intercept.go):
// - GET  /api/intercept/pending → {pending:[InterceptPending]}
// - POST /api/intercept/pending/{id}/decide body {decision:"allowed"|"denied"} → {ok:true}(409=已决策)
// - GET  /api/intercept/history?page=&size=&status=&decision_source=&q=&from=&to=
//        → {items:[InterceptApprovalRow],total,page,page_size};不带任何参数时 {items,total}
// - GET  /api/intercept/task/{taskID}?同上 → 同上
// - GET  /api/intercept/history/{id} → InterceptApprovalRow + audit
// - GET  /api/intercept/history/{id}/execution?conversation= → {conversation_id,task_id,session,seq,items:[ActivityDTO]}
// snake_case → camelCase 一律在 store mapXxx 完成。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useApprovalsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** query 断言辅助:解析 URL 的查询参数(相对路径补 base)。 */
function queryOf(call: number): URLSearchParams {
  return new URL(String(fetchMock.mock.calls[call][0]), "http://localhost").searchParams;
}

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

describe("useApprovalsStore(审批域)", () => {
  it("loadPending 拉取待审批列表并映射 snake→camel", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { pending: [pendingRow()] }));
    await useApprovalsStore.getState().loadPending();
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/intercept/pending");
    const s = useApprovalsStore.getState();
    expect(s.pendingError).toBeNull();
    expect(s.pending).toHaveLength(1);
    const p = s.pending[0];
    expect(p.id).toBe(12);
    expect(p.toolName).toBe("bash");
    expect(p.agentName).toBe("mainagent");
    expect(p.conversationId).toBe(33);
    expect(p.taskId).toBe("7");
    expect(p.toolInput).toEqual({ command: "id" });
    expect(p.decidedAt).toBeUndefined();
    expect(p.createdAt).toBe("2026-11-22T10:00:00+08:00");
  });

  it("loadPending 失败 → pendingError", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "http_500" }));
    await useApprovalsStore.getState().loadPending();
    expect(useApprovalsStore.getState().pendingError).toBe("boom");
  });

  it("decide 通过:POST body {decision:'allowed'},乐观移除待审批并静默刷新", async () => {
    let pendingCalls = 0;
    let decided = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/intercept/pending/12/decide" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ decision: "allowed" });
        expect(init.headers && (init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
        decided = true;
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url === "/api/intercept/pending") {
        pendingCalls++;
        return Promise.resolve(jsonResponse(200, { pending: pendingCalls === 1 ? [pendingRow()] : [] }));
      }
      if (url.startsWith("/api/intercept/history?")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [pendingRow(decided ? { status: "allowed", decided_at: "2026-11-22T10:05:00+08:00" } : {})],
            total: 1,
            page: 1,
            page_size: 20,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const st = useApprovalsStore.getState();
    await st.loadPending();
    await st.loadList();
    expect(useApprovalsStore.getState().pending).toHaveLength(1);
    expect(useApprovalsStore.getState().items[0]?.status).toBe("pending");

    const ok = await useApprovalsStore.getState().decide(12, "allowed");
    expect(ok).toBe(true);
    const s = useApprovalsStore.getState();
    expect(s.decideError).toBeNull();
    expect(s.decidingId).toBeNull();
    // 待审批队列移除(server 已决策,重拉为空)+ 列表行状态乐观更新
    expect(s.pending).toHaveLength(0);
    expect(s.items[0]?.status).toBe("allowed");
    // 决策后静默重拉:pending + history 各再拉一次
    expect(fetchMock.mock.calls.some(([u]) => String(u) === "/api/intercept/pending/12/decide")).toBe(true);
    expect(fetchMock.mock.calls.filter(([u]) => String(u) === "/api/intercept/pending")).toHaveLength(2);
  });

  it("decide 拒绝:POST body {decision:'denied'}", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/intercept/pending/9/decide" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ decision: "denied" });
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [] }));
      if (url.startsWith("/api/intercept/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useApprovalsStore.getState().decide(9, "denied");
    expect(ok).toBe(true);
    expect(useApprovalsStore.getState().pending).toHaveLength(0);
  });

  it("decide 409(已被处理)→ decideError,返回 false", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/intercept/pending/12/decide") {
        return Promise.resolve(jsonResponse(409, { error: "该审批已被处理", code: "http_409" }));
      }
      if (url === "/api/intercept/pending") return Promise.resolve(jsonResponse(200, { pending: [pendingRow()] }));
      if (url.startsWith("/api/intercept/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0, page: 1, page_size: 20 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useApprovalsStore.getState().loadPending();
    const ok = await useApprovalsStore.getState().decide(12, "allowed");
    expect(ok).toBe(false);
    const s = useApprovalsStore.getState();
    expect(s.decideError).toBe("该审批已被处理");
    expect(s.decidingId).toBeNull();
    // 失败后重拉 pending 对齐 server 真相,记录保留
    expect(s.pending).toHaveLength(1);
  });

  it("loadList 历史:分页 + 筛选参数拼进 query,行映射含会话/规则上下文", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        items: [
          pendingRow({
            status: "allowed",
            decision_source: "manual",
            conv_title: "目标会话",
            conv_agent_key: "mainagent",
            rule_name: "高危命令",
          }),
        ],
        total: 21,
        page: 2,
        page_size: 20,
      }),
    );
    const st = useApprovalsStore.getState();
    await st.setFilter({ status: "allowed", decisionSource: "manual", q: "#12", from: "2026-11-01", to: "2026-11-22" });
    await st.setPage(2);
    const q = queryOf(1);
    expect(q.get("page")).toBe("2");
    expect(q.get("size")).toBe("20");
    expect(q.get("status")).toBe("allowed");
    expect(q.get("decision_source")).toBe("manual");
    expect(q.get("q")).toBe("#12");
    expect(q.get("from")).toBe("2026-11-01");
    expect(q.get("to")).toBe("2026-11-22");
    const s = useApprovalsStore.getState();
    expect(s.total).toBe(21);
    expect(s.page).toBe(2);
    expect(s.scopeTaskId).toBeNull();
    const row = s.items[0];
    expect(row?.convTitle).toBe("目标会话");
    expect(row?.convAgentKey).toBe("mainagent");
    expect(row?.ruleName).toBe("高危命令");
    expect(row?.decisionSource).toBe("manual");
  });

  it("setScope 切任务域:走 /api/intercept/task/{id} 且回第 1 页;切回全局走 /history;同域短路不重拉", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { items: [pendingRow()], total: 1, page: 1, page_size: 20 }),
    );
    const st = useApprovalsStore.getState();
    await st.setPage(3); // 先翻到第 3 页
    await st.setScope("7");
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/intercept/task/7?page=1&size=20");
    expect(useApprovalsStore.getState().scopeTaskId).toBe("7");
    expect(useApprovalsStore.getState().page).toBe(1);
    await st.setScope(null);
    expect(String(fetchMock.mock.calls[2][0])).toBe("/api/intercept/history?page=1&size=20");
    expect(useApprovalsStore.getState().scopeTaskId).toBeNull();
    // 同域重复 setScope(重挂载/严格模式)短路,不发请求
    const callsBefore = fetchMock.mock.calls.length;
    await st.setScope(null);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    await st.setScope("7");
    expect(fetchMock.mock.calls.length).toBe(callsBefore + 1);
    expect(String(fetchMock.mock.calls[callsBefore][0])).toBe("/api/intercept/task/7?page=1&size=20");
  });

  it("loadList 失败 → error;清空筛选后走无参数分支", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { error: "status 必须是 pending、allowed、denied 或 timeout", code: "http_400" }),
    );
    const st = useApprovalsStore.getState();
    await st.setFilter({ status: "bogus" as never });
    expect(useApprovalsStore.getState().error).toContain("status 必须是");
    fetchMock.mockResolvedValue(jsonResponse(200, { items: [pendingRow()], total: 1 }));
    await st.setFilter({ status: undefined }); // 清除非法筛选 → 回第 1 页,URL 不带 status
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/intercept/history?page=1&size=20");
    expect(useApprovalsStore.getState().items).toHaveLength(1);
    expect(useApprovalsStore.getState().error).toBeNull();
  });

  it("openDetail 拉取审批详情,audit 映射 snake→camel", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        ...pendingRow({ id: 5, status: "allowed", decided_at: "2026-11-22T10:05:00+08:00" }),
        conv_title: "目标会话",
        conv_agent_key: "mainagent",
        rule_name: "",
        audit: {
          run_id: "r1",
          tool_use_id: "tu_1",
          correlation: "exact",
          input_digest: "abc",
          user_message: "帮我查一下",
          context: [{ kind: "user", text: "帮我查一下" }],
          captured_at: "2026-11-22T09:59:00+08:00",
          initial_action: "ask",
          initial_reason: "无规则命中,转人工",
          effective_action: "allow",
          decision_reason: "人工允许:确认安全",
          execution_status: "succeeded",
          output: "uid=0(root)",
          execution_ended_at: "2026-11-22T10:04:00+08:00",
        },
      }),
    );
    await useApprovalsStore.getState().openDetail(5);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/intercept/history/5");
    const s = useApprovalsStore.getState();
    expect(s.detailError).toBeNull();
    expect(s.detail?.id).toBe(5);
    expect(s.detail?.toolName).toBe("bash");
    expect(s.detail?.convTitle).toBe("目标会话");
    expect(s.detail?.audit?.correlation).toBe("exact");
    expect(s.detail?.audit?.toolUseId).toBe("tu_1");
    expect(s.detail?.audit?.executionStatus).toBe("succeeded");
    expect(s.detail?.audit?.effectiveAction).toBe("allow");
    expect(s.detail?.audit?.decisionReason).toBe("人工允许:确认安全");
    expect(s.detail?.audit?.context?.[0]?.kind).toBe("user");
    expect(s.detail?.audit?.executionEndedAt).toBe("2026-11-22T10:04:00+08:00");
  });

  it("loadExecution 执行回放:conversation 参数与 Activity 映射", async () => {
    fetchMock.mockResolvedValue(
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
          {
            seq: 42,
            worker: "mainagent",
            ts: "2026-11-22T10:00:05+08:00",
            kind: "tool_result",
            tool: "bash",
            tool_use_id: "tu_1",
            is_error: false,
            summary: "uid=0(root)",
          },
        ],
      }),
    );
    await useApprovalsStore.getState().loadExecution(5, 33);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/intercept/history/5/execution?conversation=33");
    const s = useApprovalsStore.getState();
    expect(s.executionError).toBeNull();
    expect(s.execution?.conversationId).toBe(33);
    expect(s.execution?.taskId).toBeNull();
    expect(s.execution?.session).toBe("main:0");
    expect(s.execution?.seq).toBe(41);
    expect(s.execution?.items).toHaveLength(2);
    const call = s.execution?.items[0];
    expect(call?.kind).toBe("tool_use");
    expect(call?.toolUseId).toBe("tu_1");
    expect(call?.isError).toBe(false);
    expect(call?.summary).toBe("执行命令");
  });

  it("loadExecution 无关联会话时不带 conversation 参数;失败 → executionError", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, { conversation_id: null, task_id: "7", session: "intent:3", seq: 8, items: [] }),
      )
      .mockResolvedValueOnce(
        jsonResponse(409, { error: "未找到可唯一关联的原始工具调用;记录可能已删除,或旧审批没有保存关联 ID", code: "http_409" }),
      );
    const st = useApprovalsStore.getState();
    await st.loadExecution(6, null);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/intercept/history/6/execution");
    expect(useApprovalsStore.getState().execution?.session).toBe("intent:3");
    expect(useApprovalsStore.getState().execution?.taskId).toBe("7");
    await st.loadExecution(7, null);
    expect(useApprovalsStore.getState().executionError).toContain("未找到可唯一关联的原始工具调用");
  });
});
