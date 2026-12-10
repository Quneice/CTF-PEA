// chatUpgrade.test.ts — chat 页升级(T25)store 契约测试。
// 多会话自由对话(server/server.go conversations 路由,cursor 轮询非 SSE):
// - 列表:GET /api/conversations → {conversations:[{...db.Conversation, running}]}
// - 增量:GET /api/conversations/{id}/messages?since=<cursor> → {items,cursor,running,hasMore}
//          (无 since = 最新历史页;?before=<earliest> = 向上翻页)
// - 发送:POST /api/conversations/{id}/messages {message, attachments?} → 202(Ruling-7:
//          自由对话端点 = conversations 消息端点;任务域 = POST /api/chat?task= 已由
//          sessionsStore.test 覆盖)
// - 停止:POST /api/conversations/{id}/stop;附件:POST /api/chat/upload?scope=session&id=conv-{id}
// - PATCH /api/conversations/{id} {title|pinned}(rename/pin);PATCH .../profile {llm_profile_id}
// - 批量删:POST /api/conversations/delete/batch {ids}(server 上限 100,前端分块)
// Phase 1 任务域断言已按 Ruling-2 迁移至 sessionsStore.test(result/is_error 复位等),
// 两 store 合并计覆盖面不缩水(详见 task-25-report)。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeMention } from "../../lib/mentions";
import { useChatStore } from "../useChatStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

/** server db.Conversation JSON(snake_case)+ 列表接口附加的 running。 */
function conv(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    agent_key: "auto",
    title: `对话 ${id}`,
    llm_profile_id: null,
    pinned: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    running: false,
    ...extra,
  };
}

/** server activityDTO(snake_case;列表端点 detail 懒加载省略)。 */
function msgDTO(seq: number, extra: Record<string, unknown> = {}) {
  return {
    seq,
    worker: "auto",
    kind: "text",
    summary: `s${seq}`,
    is_error: false,
    ts: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

function resetStore() {
  useChatStore.getState().close();
  useChatStore.setState({
    conversations: [],
    conversationsLoaded: false,
    agents: [],
    activeId: null,
    messages: [],
    running: false,
    sending: false,
    uploading: false,
    pendingAttachments: [],
    loadingHistory: false,
    loadingMore: false,
    hasMore: false,
    error: null,
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  resetStore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("会话列表与 CRUD(自由对话域)", () => {
  it("loadConversations → GET /api/conversations,snake→camel 映射且 running 透传", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(
          jsonResponse(200, {
            conversations: [
              conv(1, { pinned: true, running: true, title: "置顶对话", task_id: 12 }),
              conv(2, { agent_key: "recon" }),
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().loadConversations();
    const s = useChatStore.getState();
    expect(s.conversationsLoaded).toBe(true);
    expect(s.conversations).toHaveLength(2);
    expect(s.conversations[0]).toMatchObject({ id: 1, agentKey: "auto", title: "置顶对话", pinned: true, running: true, taskId: 12 });
    expect(s.conversations[1]).toMatchObject({ id: 2, agentKey: "recon", running: false });
    expect(s.conversations[1]?.taskId).toBeUndefined();
  });

  it("createConversation → POST /api/conversations {agent_key,title,llm_profile_id},插入列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ agent_key: "auto", title: "", llm_profile_id: null, task_id: null });
        return Promise.resolve(jsonResponse(200, conv(9, { title: "新对话" })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const created = await useChatStore.getState().createConversation("auto", "", null);
    expect(created?.id).toBe(9);
    expect(useChatStore.getState().conversations.map((c) => c.id)).toContain(9);
  });

  it("createConversation 绑定任务 → POST task_id,列表保留 taskId", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations")) {
        expect(JSON.parse(String(init?.body))).toEqual({ agent_key: "recon", title: "", llm_profile_id: null, task_id: 12 });
        return Promise.resolve(jsonResponse(200, conv(10, { task_id: 12 })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const created = await useChatStore.getState().createConversation("recon", "", null, 12);
    expect(created?.taskId).toBe(12);
    expect(useChatStore.getState().conversations.find((c) => c.id === 10)?.taskId).toBe(12);
  });

  it("setConversationTask → PATCH /api/conversations/{id}/task 并回写/解绑", async () => {
    useChatStore.setState({ conversations: [conv(1) as never] });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/1/task")) {
        expect(init?.method).toBe("PATCH");
        const body = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse(200, conv(1, { task_id: body.task_id })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useChatStore.getState().setConversationTask(1, 12)).toBe(true);
    expect(useChatStore.getState().conversations[0]?.taskId).toBe(12);
    expect(await useChatStore.getState().setConversationTask(1, null)).toBe(true);
    expect(useChatStore.getState().conversations[0]?.taskId).toBeUndefined();
  });

  it("renameConversation → PATCH /api/conversations/{id} {title}", async () => {
    useChatStore.setState({ conversations: [conv(1) as never] });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/1")) {
        expect(init?.method).toBe("PATCH");
        expect(JSON.parse(String(init?.body))).toEqual({ title: "改过的标题" });
        return Promise.resolve(jsonResponse(200, conv(1, { title: "改过的标题" })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useChatStore.getState().renameConversation(1, "改过的标题");
    expect(ok).toBe(true);
    expect(useChatStore.getState().conversations[0]?.title).toBe("改过的标题");
  });

  it("togglePinned → PATCH /api/conversations/{id} {pinned}", async () => {
    useChatStore.setState({ conversations: [conv(1) as never] });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/1")) {
        expect(init?.method).toBe("PATCH");
        expect(JSON.parse(String(init?.body))).toEqual({ pinned: true });
        return Promise.resolve(jsonResponse(200, conv(1, { pinned: true })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useChatStore.getState().togglePinned(1, true);
    expect(ok).toBe(true);
    expect(useChatStore.getState().conversations[0]?.pinned).toBe(true);
  });

  it("updateProfile → PATCH /api/conversations/{id}/profile {llm_profile_id}(null 清除)", async () => {
    useChatStore.setState({ conversations: [conv(1) as never] });
    const bodies: unknown[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/1/profile")) {
        bodies.push(JSON.parse(String(init?.body)));
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useChatStore.getState().updateProfile(1, 7)).toBe(true);
    expect(await useChatStore.getState().updateProfile(1, null)).toBe(true);
    expect(bodies).toEqual([{ llm_profile_id: 7 }, { llm_profile_id: null }]);
    expect(useChatStore.getState().conversations[0]?.llmProfileId).toBeUndefined();
  });

  it("deleteConversation → DELETE,移出列表;删的是当前会话则清空消息区", async () => {
    useChatStore.setState({ conversations: [conv(1) as never, conv(2) as never], activeId: 2, messages: [msgDTO(3) as never] });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/2")) {
        expect(init?.method).toBe("DELETE");
        return Promise.resolve(jsonResponse(200, { deleted: 2 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useChatStore.getState().deleteConversation(2)).toBe(true);
    const s = useChatStore.getState();
    expect(s.conversations.map((c) => c.id)).toEqual([1]);
    expect(s.activeId).toBeNull();
    expect(s.messages).toEqual([]);
  });

  it("deleteConversations → POST /conversations/delete/batch,逐项 ok/error,失败的保留", async () => {
    useChatStore.setState({ conversations: [conv(1) as never, conv(2) as never, conv(3) as never], activeId: 1 });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/delete/batch")) {
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as { ids: number[] };
        expect(body.ids).toEqual([1, 2, 3]);
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              { id: 1, ok: true },
              { id: 2, ok: true },
              { id: 3, ok: false, error: "conversation not found" },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const r = await useChatStore.getState().deleteConversations([1, 2, 3]);
    expect(r.deleted).toBe(2);
    expect(r.failed).toEqual([{ id: 3, error: "conversation not found" }]);
    const s = useChatStore.getState();
    expect(s.conversations.map((c) => c.id)).toEqual([3]);
    expect(s.activeId).toBeNull();
  });

  it("deleteConversations 分块:server 上限 100,>100 拆多次请求", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/delete/batch")) {
        const body = JSON.parse(String(init?.body)) as { ids: number[] };
        return Promise.resolve(jsonResponse(200, { items: body.ids.map((id) => ({ id, ok: true })) }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const r = await useChatStore.getState().deleteConversations(ids);
    expect(r.deleted).toBe(120);
    const batchCalls = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/api/conversations/delete/batch"));
    expect(batchCalls).toHaveLength(2);
    expect((JSON.parse(String(batchCalls[0]![1]?.body)) as { ids: number[] }).ids).toHaveLength(100);
    expect((JSON.parse(String(batchCalls[1]![1]?.body)) as { ids: number[] }).ids).toHaveLength(20);
  });
});

describe("打开会话 + cursor 轮询增量", () => {
  /** 增量尾帧可被测试改写;since 轮询返回它。 */
  let tail: { items: unknown[]; cursor: number; running: boolean };

  function wireOpen(id: number, history: { items: unknown[]; cursor: number; running: boolean; hasMore?: boolean }) {
    tail = { items: [], cursor: history.cursor, running: history.running };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${id}/messages`)) {
        if (url.includes("since=")) return Promise.resolve(jsonResponse(200, tail));
        // 无 since = 最新历史页
        return Promise.resolve(
          jsonResponse(200, { items: history.items, cursor: history.cursor, running: history.running, hasMore: history.hasMore ?? false }),
        );
      }
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [conv(id)] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("open → 最新历史页映射 camelCase;cursor/hasMore/running 锚定", async () => {
    wireOpen(3, { items: [msgDTO(4), msgDTO(5, { kind: "user", worker: "auto" })], cursor: 5, running: false, hasMore: true });
    await useChatStore.getState().open(3);
    const s = useChatStore.getState();
    expect(s.activeId).toBe(3);
    expect(s.messages.map((m) => m.seq)).toEqual([4, 5]);
    expect(s.messages[1]?.kind).toBe("user");
    expect(s.hasMore).toBe(true);
    expect(s.running).toBe(false);
    // 空轮询(未运行)不触发
    const tailCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("since="));
    expect(tailCalls).toHaveLength(0);
  });

  it("running 会话 → 立即 + 1s 轮询 ?since= 增量;重复 seq 去重;running=false 停轮询并刷新列表(auto-title)", async () => {
    vi.useFakeTimers();
    wireOpen(3, { items: [msgDTO(4), msgDTO(5)], cursor: 5, running: true, hasMore: false });
    await useChatStore.getState().open(3);
    expect(useChatStore.getState().running).toBe(true);

    await vi.advanceTimersByTimeAsync(0); // 打开即拉一次尾帧(空)
    const sinceUrl = fetchMock.mock.calls.map((c) => String(c[0])).find((u) => u.includes("since="));
    expect(sinceUrl).toContain("/api/conversations/3/messages?since=5");

    // 第二跳:增量 6 + 重放 5(去重)→ 只追加 6;server 报 running=false → 停
    tail = { items: [msgDTO(5), msgDTO(6)], cursor: 6, running: false };
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    const s = useChatStore.getState();
    expect(s.messages.map((m) => m.seq)).toEqual([4, 5, 6]);
    expect(s.running).toBe(false);
    // 停轮询后刷新会话列表(首条消息 auto-title 落地)
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/api/conversations"))).toBe(true);

    // 已停:再等也不再有 messages 轮询
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/messages"))).toBe(false);
  });

  it("loadEarlier → GET ?before=<最早 seq> 翻页前置合并,hasMore 推进;守卫防重复", async () => {
    wireOpen(3, { items: [msgDTO(8), msgDTO(9)], cursor: 9, running: false, hasMore: true });
    await useChatStore.getState().open(3);
    fetchMock.mockClear();
    // 拦截翻页响应
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/conversations/3/messages") && url.includes("before=8")) {
        return Promise.resolve(
          jsonResponse(200, { items: [msgDTO(6), msgDTO(7)], cursor: 9, running: false, hasMore: false }),
        );
      }
      if (url.includes("/api/conversations/3/messages")) {
        return Promise.resolve(jsonResponse(200, { items: [msgDTO(8), msgDTO(9)], cursor: 9, running: false, hasMore: true }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().loadEarlier();
    expect(useChatStore.getState().messages.map((m) => m.seq)).toEqual([6, 7, 8, 9]);
    expect(useChatStore.getState().hasMore).toBe(false);
    // hasMore=false 后再调 → 不发请求
    fetchMock.mockClear();
    await useChatStore.getState().loadEarlier();
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it("close() 停轮询(定时器清空),保留列表与当前视图", async () => {
    vi.useFakeTimers();
    wireOpen(3, { items: [msgDTO(4)], cursor: 4, running: true, hasMore: false });
    useChatStore.setState({ conversations: [conv(3) as never] });
    await useChatStore.getState().open(3);
    await vi.advanceTimersByTimeAsync(0);
    useChatStore.getState().close();
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/messages"))).toBe(false);
    expect(useChatStore.getState().activeId).toBe(3);
    expect(useChatStore.getState().conversations).toHaveLength(1);
  });

  it("切会话:open 另一会话重置消息区,过期响应不落地", async () => {
    wireOpen(3, { items: [msgDTO(4)], cursor: 4, running: false });
    await useChatStore.getState().open(3);
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/conversations/5/messages")) {
        // 慢响应:open(5) 之后才 resolve
        return new Promise((resolve) =>
          setTimeout(() => resolve(jsonResponse(200, { items: [msgDTO(40)], cursor: 40, running: false, hasMore: false })), 50),
        );
      }
      if (url.includes("/api/conversations/3/messages")) {
        return Promise.resolve(jsonResponse(200, { items: [msgDTO(4)], cursor: 4, running: false, hasMore: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    vi.useFakeTimers();
    const p = useChatStore.getState().open(5);
    // 5 的响应未回前切回 3
    await useChatStore.getState().open(3);
    await vi.advanceTimersByTimeAsync(50);
    await p;
    const s = useChatStore.getState();
    expect(s.activeId).toBe(3);
    expect(s.messages.map((m) => m.seq)).toEqual([4]); // 5 的过期历史被丢弃
  });
});

describe("发送 / 附件 / 停止 / 详情(自由对话端点)", () => {
  function wireConv(id: number, history: { items: unknown[]; cursor: number; running: boolean }) {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${id}/messages`) && url.includes("since=")) {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: history.cursor, running: false }));
      }
      if (url.includes(`/api/conversations/${id}/messages`)) {
        return Promise.resolve(jsonResponse(200, { items: history.items, cursor: history.cursor, running: false, hasMore: false }));
      }
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [conv(id)] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("send → POST /api/conversations/{id}/messages {message}(自由对话不走 POST /api/chat)", async () => {
    wireConv(3, { items: [], cursor: 0, running: false });
    await useChatStore.getState().open(3);
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/3/messages") && !url.includes("?")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ message: "你好" });
        return Promise.resolve(jsonResponse(202, { status: "accepted" }));
      }
      if (url.includes("since=")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: true }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useChatStore.getState().send("你好");
    expect(ok).toBe(true);
    expect(useChatStore.getState().running).toBe(true);
    // 发送后立即拉一次尾帧(把落库的人 turn 拉回来)
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("since="))).toBe(true);
    // 从未调用任务域端点
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/chat?task="))).toBe(false);
  });

  it("附件先 upload(scope=session&id=conv-3)后随消息发送;成功后清 pending", async () => {
    wireConv(3, { items: [], cursor: 0, running: false });
    await useChatStore.getState().open(3);
    const file = new File(["report"], "report.txt", { type: "text/plain" });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/chat/upload")) {
        expect(url).toContain("scope=session");
        expect(url).toContain("id=conv-3");
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeInstanceOf(FormData);
        expect((init?.body as FormData).get("file")).toBeTruthy();
        return Promise.resolve(
          jsonResponse(200, { attachments: [{ name: "report.txt", path: "uploads/report.txt", size: 6 }] }),
        );
      }
      if (url.endsWith("/api/conversations/3/messages") && !url.includes("?")) {
        const body = JSON.parse(String(init?.body)) as { message: string; attachments?: unknown[] };
        expect(body.message).toBe("分析附件");
        expect(body.attachments).toEqual([{ name: "report.txt", path: "uploads/report.txt", size: 6 }]);
        return Promise.resolve(jsonResponse(202, { status: "accepted" }));
      }
      if (url.includes("since=")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: false }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useChatStore.getState().uploadAttachments([file])).toBe(true);
    expect(useChatStore.getState().pendingAttachments).toHaveLength(1);
    expect(await useChatStore.getState().send("分析附件")).toBe(true);
    expect(useChatStore.getState().pendingAttachments).toEqual([]);
  });

  it("发送失败(409)→ false + error;pending 附件恢复不清空", async () => {
    wireConv(3, { items: [], cursor: 0, running: false });
    await useChatStore.getState().open(3);
    useChatStore.setState({ pendingAttachments: [{ name: "a.txt", path: "uploads/a.txt", size: 1 }] });
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/3/messages") && !url.includes("?")) {
        return Promise.resolve(jsonResponse(409, { error: "该会话正在处理上一条消息，请稍候" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useChatStore.getState().send("x")).toBe(false);
    const s = useChatStore.getState();
    expect(s.error).toBe("该会话正在处理上一条消息，请稍候");
    expect(s.sending).toBe(false);
    expect(s.pendingAttachments).toHaveLength(1);
    expect(s.running).toBe(false);
  });

  it("running / sending / 空输入 守卫:不发请求", async () => {
    wireConv(3, { items: [], cursor: 0, running: false });
    await useChatStore.getState().open(3);
    fetchMock.mockClear(); // open 的历史请求不计入守卫断言
    useChatStore.setState({ running: true });
    expect(await useChatStore.getState().send("x")).toBe(false);
    useChatStore.setState({ running: false, sending: true });
    expect(await useChatStore.getState().send("x")).toBe(false);
    useChatStore.setState({ sending: false });
    expect(await useChatStore.getState().send("   ")).toBe(false);
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/api/conversations/3/messages"));
    expect(posts).toHaveLength(0);
  });

  it("stop → POST /api/conversations/{id}/stop;轮询在 server 报 running=false 后自停", async () => {
    vi.useFakeTimers();
    let serverRunning = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/3/stop")) {
        expect(init?.method).toBe("POST");
        return Promise.resolve(jsonResponse(200, { status: "stopping" }));
      }
      if (url.includes("/api/conversations/3/messages")) {
        if (url.includes("since=")) {
          return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: serverRunning }));
        }
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: false, hasMore: false }));
      }
      if (url.endsWith("/api/conversations/3/messages") && init?.method === "POST") {
        return Promise.resolve(jsonResponse(202, { status: "accepted" }));
      }
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [conv(3)] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().open(3);
    serverRunning = true; // 一轮进行中
    expect(await useChatStore.getState().send("开始")).toBe(true);
    await vi.advanceTimersByTimeAsync(0); // 立即首跳,轮询链挂上
    expect(useChatStore.getState().running).toBe(true);

    await useChatStore.getState().stop(); // POST stop;轮询继续等 server 复位
    serverRunning = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(useChatStore.getState().running).toBe(false);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("since="))).toBe(false);
  });

  it("fetchDetail → GET /api/conversations/{id}/messages/{seq},detail 合并进消息", async () => {
    wireConv(3, { items: [msgDTO(9, { summary: "截断摘要" })], cursor: 9, running: false });
    await useChatStore.getState().open(3);
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/3/messages/9")) {
        return Promise.resolve(jsonResponse(200, { detail: '{"todos":[{"content":"扫描网段","status":"completed"}]}' }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const detail = await useChatStore.getState().fetchDetail(9);
    expect(detail).toContain("todos");
    expect(useChatStore.getState().messages.find((m) => m.seq === 9)?.detail).toContain("todos");
  });
});

describe("轮询死区恢复(回合中切页 close() → running 卡 true)", () => {
  /**
   * 复现线上现场:send 后切走页面(ChatPage unmount → close() 只停轮询、running 保留),
   * 再回来时挂载逻辑因 activeId 与 URL 一致跳过 open() → 无人重启轮询,
   * server 侧回合结束(running=false)后 UI 永远停在「处理中…」且 send 被 running 守卫拒绝。
   * 返回把 server 置回空闲的钩子。
   */
  async function stuckAfterLeave(id: number) {
    let serverRunning = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/conversations/${id}/stop`)) {
        expect(init?.method).toBe("POST");
        return Promise.resolve(jsonResponse(200, { status: "stopping" }));
      }
      if (url.includes(`/api/conversations/${id}/messages`) && url.includes("since=")) {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 9, running: serverRunning }));
      }
      if (url.includes(`/api/conversations/${id}/messages`)) {
        return Promise.resolve(jsonResponse(200, { items: [msgDTO(9)], cursor: 9, running: false, hasMore: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().open(id);
    serverRunning = true;
    expect(await useChatStore.getState().send("开始")).toBe(true);
    await vi.advanceTimersByTimeAsync(0); // 首跳,轮询链挂上
    expect(useChatStore.getState().running).toBe(true);
    useChatStore.getState().close(); // 切走页面:轮询死,running 保留 true —— 死区
    fetchMock.mockClear();
    expect(useChatStore.getState().running).toBe(true);
    return () => {
      serverRunning = false;
    };
  }

  it("resume():死区中 server 已结束 → 重启轮询一跳收敛 running=false 并自停", async () => {
    vi.useFakeTimers();
    const finishTurn = await stuckAfterLeave(3);
    finishTurn(); // server 回合已结束,UI 无从得知
    useChatStore.getState().resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(useChatStore.getState().running).toBe(false);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    // 收敛后不再轮询
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("since="))).toBe(false);
  });

  it("stop():死区中点击停止 → POST stop 后重启轮询拿 running=false(不再永远「处理中…」)", async () => {
    vi.useFakeTimers();
    const finishTurn = await stuckAfterLeave(3);
    finishTurn(); // stop POST 返回时 server 已取消并结束回合(mock 同步读状态,先置空闲)
    await useChatStore.getState().stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(useChatStore.getState().running).toBe(false);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("since="))).toBe(false);
  });

  it("resume():循环活着时是 no-op,不叠加第二条轮询链", async () => {
    vi.useFakeTimers();
    let serverRunning = true;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/conversations/3/messages") && url.includes("since=")) {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 9, running: serverRunning }));
      }
      if (url.includes("/api/conversations/3/messages")) {
        return Promise.resolve(jsonResponse(200, { items: [msgDTO(9)], cursor: 9, running: true, hasMore: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().open(3);
    void serverRunning;
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockClear();
    useChatStore.getState().resume();
    await vi.advanceTimersByTimeAsync(5000);
    const polls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("since=")).length;
    expect(polls).toBe(5); // 1s 一跳;若叠加两条链会是 10
  });
});

describe("agents 提及候选 + activeMention 输入侧 token", () => {
  it("loadAgents → GET /api/agents,仅保留可对话 agent(非 builtin 或 role=assistant)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/agents")) {
        return Promise.resolve(
          jsonResponse(200, {
            agents: [
              { id: "1", key: "auto", name: "Auto", role: "assistant", builtin: true, enabled: true, description: "自动路由" },
              { id: "2", key: "mainagent", name: "主 Agent", role: "orchestrator", builtin: true, enabled: true, description: "" },
              { id: "3", key: "recon-detail", name: "侦察细化", role: "assistant", builtin: false, enabled: true, description: "" },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().loadAgents();
    const keys = useChatStore.getState().agents.map((a) => a.key);
    expect(keys).toEqual(["auto", "recon-detail"]);
  });

  it("activeMention:caret 在 @token 内返回区间与 query;词前缀/空白/换行关闭", () => {
    expect(activeMention("看 @re", 6)).toEqual({ start: 2, end: 6, query: "re" });
    expect(activeMention("@re", 3)).toEqual({ start: 0, end: 3, query: "re" });
    expect(activeMention("a@re", 4)).toBeNull(); // @ 前是词字符(邮箱)
    expect(activeMention("@re det", 7)).toBeNull(); // query 含空白
    expect(activeMention("@re\nx", 3)).toEqual({ start: 0, end: 3, query: "re" });
  });
});

