import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityToMessage, useChatStore } from "../useChatStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

class EventSourceStub {
  static last: EventSourceStub | null = null;
  url: string;
  closed = false;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    EventSourceStub.last = this;
  }
  close() {
    this.closed = true;
  }
}

const fetchMock = vi.fn<typeof fetch>();

function activity(seq: number, worker: string, kind: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ seq, worker, kind, summary: `${kind}-${seq}`, detail: "", is_error: false, ts: "", ...extra });
}

beforeEach(() => {
  vi.stubGlobal("EventSource", EventSourceStub as unknown as typeof EventSource);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  EventSourceStub.last = null;
  useChatStore.getState().close();
  useChatStore.setState({ taskId: null, messages: [], running: false, error: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
  EventSourceStub.last = null;
});

describe("activityToMessage 事件归一化", () => {
  it("mainagent 事件 → 消息", () => {
    const m = activityToMessage(JSON.parse(activity(5, "mainagent", "text", { detail: "# 标题" })));
    expect(m).toEqual({
      seq: 5,
      role: "assistant",
      kind: "text",
      tool: "",
      summary: "text-5",
      detail: "# 标题",
      isError: false,
      ts: "",
    });
  });

  it("user kind → role=user;非 mainagent → null;畸形输入 → null", () => {
    expect(activityToMessage(JSON.parse(activity(1, "mainagent", "user")))?.role).toBe("user");
    expect(activityToMessage(JSON.parse(activity(2, "planner", "text")))).toBeNull();
    expect(activityToMessage("not-an-object")).toBeNull();
    expect(activityToMessage(null)).toBeNull();
  });
});

describe("useChatStore.open", () => {
  it("拉取历史 + 打开 SSE 流,重复 seq 与非 mainagent 不重复追加", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: true }));
      if (url.includes("/exploration/activity?")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              JSON.parse(activity(1, "mainagent", "user", { summary: "你好" })),
              JSON.parse(activity(2, "mainagent", "text", { detail: "答复" })),
            ],
            cursor: 2,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().open("7");
    const s = useChatStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.running).toBe(true); // chat/status
    expect(s.messages.map((m) => m.seq)).toEqual([1, 2]);
    const es = EventSourceStub.last!;
    expect(es.url).toContain("/api/exploration/activity/stream?task=7&token=");

    // 流上:重复 seq2 去重;非 mainagent 丢弃;新 seq3 追加
    es.onmessage?.({ data: activity(2, "mainagent", "text") } as MessageEvent);
    es.onmessage?.({ data: activity(3, "planner", "text") } as MessageEvent);
    es.onmessage?.({ data: activity(3, "mainagent", "thinking") } as MessageEvent);
    expect(useChatStore.getState().messages.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("close() 关闭流但保留消息", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { running: false }));
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      return Promise.resolve(jsonResponse(200, { items: [], cursor: 0 }));
    });
    await useChatStore.getState().open("7");
    useChatStore.getState().close();
    expect(EventSourceStub.last!.closed).toBe(true);
    expect(useChatStore.getState().taskId).toBe("7");
  });
});

describe("useChatStore.send / stop / result", () => {
  function wire() {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      if (url.includes("/exploration/activity?")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0 }));
      if (url.endsWith("/api/chat?task=7")) {
        return Promise.resolve(jsonResponse(202, { status: "accepted", mode: "llm" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("send → POST /api/chat?task=7 → running=true;result 事件 → running=false", async () => {
    wire();
    await useChatStore.getState().open("7");
    const ok = await useChatStore.getState().send("扫描 10.0.0.1");
    expect(ok).toBe(true);
    expect(useChatStore.getState().running).toBe(true);
    const es = EventSourceStub.last!;
    es.onmessage?.({ data: activity(4, "mainagent", "result", { detail: "结论" }) } as MessageEvent);
    expect(useChatStore.getState().running).toBe(false);
    const msgs = useChatStore.getState().messages;
    const last = msgs[msgs.length - 1]!;
    expect(last.kind).toBe("result");
    expect(last.role).toBe("assistant");
  });

  it("running 中拒绝重复发送(客户端守卫)", async () => {
    wire();
    await useChatStore.getState().open("7");
    useChatStore.setState({ running: true });
    const ok = await useChatStore.getState().send("第二条");
    expect(ok).toBe(false);
    // 未发请求
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/api/chat?task=7"));
    expect(posts).toHaveLength(0);
  });

  it("服务端 409 → error 且 running 复位", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      if (url.includes("/exploration/activity?")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0 }));
      return Promise.resolve(jsonResponse(409, { error: "主 Agent 正在处理上一条消息，请稍候", code: "busy" }));
    });
    await useChatStore.getState().open("7");
    const ok = await useChatStore.getState().send("x");
    expect(ok).toBe(false);
    expect(useChatStore.getState().running).toBe(false);
    expect(useChatStore.getState().error).toBe("主 Agent 正在处理上一条消息，请稍候");
  });

  it("stop → POST /api/tasks/7/chat/stop", async () => {
    wire();
    await useChatStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await useChatStore.getState().stop();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/tasks/7/chat/stop");
  });

  it("rule 模式(200 mode:rule)→ running 保持 false,输入不冻结", async () => {
    // 首次启动未配 LLM 即此路径:同步 200 返回,服务端只会发 text 事件,永不发 result。
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      if (url.includes("/exploration/activity?")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0 }));
      if (url.endsWith("/api/chat?task=7")) {
        return Promise.resolve(jsonResponse(200, { reply: "规则回复", mode: "rule" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useChatStore.getState().open("7");
    const ok = await useChatStore.getState().send("你好");
    expect(ok).toBe(true);
    expect(useChatStore.getState().running).toBe(false);
  });

  it("LLM 轮出错(text + is_error)→ running 复位", async () => {
    wire();
    await useChatStore.getState().open("7");
    await useChatStore.getState().send("x");
    expect(useChatStore.getState().running).toBe(true);
    EventSourceStub.last!.onmessage?.({
      data: activity(9, "mainagent", "text", { is_error: true, summary: "（主 Agent 出错：bad key）" }),
    } as MessageEvent);
    expect(useChatStore.getState().running).toBe(false);
  });

  it("stop 成功 → running 复位(服务端已清 busy,前端不冻结)", async () => {
    wire();
    await useChatStore.getState().open("7");
    await useChatStore.getState().send("x");
    expect(useChatStore.getState().running).toBe(true);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await useChatStore.getState().stop();
    expect(useChatStore.getState().running).toBe(false);
  });
});
