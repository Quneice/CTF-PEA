// chatUpgradeRace.test.ts — 切会话竞态守卫(审查 Important-1):
// fetchDetail / uploadAttachments / send 三处 await 后校验 activeId,挂起的旧响应
// 不得落地到切换后的新会话(同 tick/open/loadEarlier 的守卫模式)。
// 变异验证:去掉三处守卫 → 本文件 3 条测试全红。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../useChatStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function conv(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    agentKey: "auto",
    title: `对话 ${id}`,
    pinned: false,
    pinnedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    running: false,
    ...extra,
  };
}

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

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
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
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("切会话竞态守卫(挂起请求 → 切会话 → 放行旧响应不落地)", () => {
  /** 慢响应挂起:3 号会话的写操作延时 50ms 才 resolve;5 号会话即时。 */
  function wireRace(history5: { items: unknown[]; cursor: number }) {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // 会话 3:detail / upload / send POST 均挂起
      if (url.includes("/api/conversations/3/messages/9")) {
        return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { detail: "A 会话的正文" })), 50));
      }
      if (url.includes("/api/chat/upload") && url.includes("id=conv-3")) {
        return new Promise((resolve) =>
          setTimeout(() => resolve(jsonResponse(200, { attachments: [{ name: "a.txt", path: "uploads/a.txt", size: 1 }] })), 50),
        );
      }
      if (url.endsWith("/api/conversations/3/messages") && init?.method === "POST") {
        return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(202, { status: "accepted" })), 50));
      }
      // 会话 3 其余(打开历史)即时
      if (url.includes("/api/conversations/3/messages")) {
        return Promise.resolve(jsonResponse(200, { items: [msgDTO(9, { summary: "A 摘要" })], cursor: 9, running: false, hasMore: false }));
      }
      // 会话 5:一切即时,历史放同 seq 的消息(验证 detail 不串号)
      if (url.includes("/api/conversations/5/messages")) {
        if (url.includes("since=")) return Promise.resolve(jsonResponse(200, { items: [], cursor: history5.cursor, running: false }));
        return Promise.resolve(
          jsonResponse(200, { items: history5.items, cursor: history5.cursor, running: false, hasMore: false }),
        );
      }
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [conv(3), conv(5)] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("fetchDetail 挂起期间切会话:旧正文不污染新会话同 seq 消息", async () => {
    wireRace({ items: [msgDTO(9, { summary: "B 摘要" })], cursor: 9 });
    await useChatStore.getState().open(3);
    vi.useFakeTimers();
    const p = useChatStore.getState().fetchDetail(9);
    await useChatStore.getState().open(5);
    await vi.advanceTimersByTimeAsync(50); // 放行会话 3 的 detail 响应
    const detail = await p;
    expect(detail).toBe(""); // 过期响应丢弃
    const s = useChatStore.getState();
    expect(s.activeId).toBe(5);
    // 新会话同 seq(9)的消息 detail 未被污染(保持 undefined,展示层用 summary)
    expect(s.messages.find((m) => m.seq === 9)?.detail).toBeUndefined();
  });

  it("uploadAttachments 挂起期间切会话:旧附件不进新会话 pendingAttachments", async () => {
    wireRace({ items: [], cursor: 0 });
    await useChatStore.getState().open(3);
    const file = new File(["x"], "a.txt", { type: "text/plain" });
    vi.useFakeTimers();
    const p = useChatStore.getState().uploadAttachments([file]);
    await useChatStore.getState().open(5);
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBe(false);
    const s = useChatStore.getState();
    expect(s.activeId).toBe(5);
    expect(s.pendingAttachments).toEqual([]); // 会话 3 的附件不随会话 5 发出
    expect(s.uploading).toBe(false); // open(5) 已复位,守卫不再误置
  });

  it("send 挂起期间切会话:旧会话 202 不把 running/轮询挂到新会话", async () => {
    wireRace({ items: [], cursor: 0 });
    await useChatStore.getState().open(3);
    vi.useFakeTimers();
    const p = useChatStore.getState().send("旧会话的消息");
    await useChatStore.getState().open(5);
    await vi.advanceTimersByTimeAsync(50); // 放行会话 3 的 202
    expect(await p).toBe(false);
    const s = useChatStore.getState();
    expect(s.activeId).toBe(5);
    expect(s.running).toBe(false);
    expect(s.sending).toBe(false);
    // 新会话无轮询链
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("since="))).toBe(false);
  });
});
