import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SSE_RECONNECT_MS, useSessionsStore } from "../useSessionsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

class EventSourceStub {
  static last: EventSourceStub | null = null;
  url: string;
  closed = false;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onopen: ((ev: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    EventSourceStub.last = this;
  }
  close() {
    this.closed = true;
  }
}

const fetchMock = vi.fn<typeof fetch>();

/** 服务端 activity DTO(snake_case)JSON 帧。 */
function frame(seq: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ seq, worker: "mainagent", kind: "text", summary: `s${seq}`, is_error: false, ts: "2026-01-01T00:00:00Z", ...extra });
}

/** 历史页活动 DTO(带 main_seg / intent_id)。 */
function dto(seq: number, extra: Record<string, unknown> = {}) {
  return JSON.parse(frame(seq, extra));
}

/** 空任务起步:主会话分段 0、空历史、快照游标 5、一个意图。 */
function wireBaseline(opts: { historyItems?: unknown[]; snapshot?: number; hasMore?: boolean; intents?: unknown[] } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
    if (url.includes("/exploration/main-sessions")) {
      return Promise.resolve(jsonResponse(200, { sessions: [{ seq: 0, created_at: "2026-01-01T00:00:00Z" }], current: 0 }));
    }
    if (url.includes("/exploration/activity/history")) {
      return Promise.resolve(
        jsonResponse(200, {
          items: opts.historyItems ?? [],
          snapshot_cursor: opts.snapshot ?? 5,
          earliest_cursor: 0,
          has_more: opts.hasMore ?? false,
        }),
      );
    }
    if (url.includes("/exploration/intents")) {
      return Promise.resolve(
        jsonResponse(200, opts.intents ?? [{ id: "11", type: "intent", payload: JSON.stringify({ summary: "扫描内网" }), state: "running", origin: "planner", ts: "2026-01-01T00:00:00Z" }]),
      );
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

beforeEach(() => {
  vi.stubGlobal("EventSource", EventSourceStub as unknown as typeof EventSource);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  EventSourceStub.last = null;
  useSessionsStore.getState().close();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  EventSourceStub.last = null;
});

describe("useSessionsStore.open + SSE 实时流", () => {
  it("拉历史开流:since=快照游标;推 3 条 message 帧 → activities 长度 3 且分树正确", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    const es = EventSourceStub.last!;
    expect(es.url).toContain("/api/exploration/activity/stream?task=7");
    expect(es.url).toContain("since=5"); // 快照游标:历史(id≤5)与直播(id>5)无缝

    es.onopen?.({} as Event);
    expect(useSessionsStore.getState().sseLive).toBe(true);

    es.onmessage?.({ data: frame(6, { main_seg: 0 }) } as MessageEvent);
    es.onmessage?.({ data: frame(7, { main_seg: 0, detail: "**正文**" }) } as MessageEvent);
    es.onmessage?.({ data: frame(8, { worker: "work#1", kind: "tool_use", tool: "nmap", intent_id: "11" }) } as MessageEvent);

    const s = useSessionsStore.getState();
    expect(s.activities).toHaveLength(3);
    expect(s.activities.map((a) => a.seq)).toEqual([6, 7, 8]);
    expect(s.sessions.main).toHaveLength(2); // mainagent 两条
    expect(s.sessions.intents["11"]).toHaveLength(1); // worker 归意图子会话
    expect(s.meta["main:0"]?.lastTs).toBeTruthy();
    // 非活跃会话累计未读;活跃的 main:0 不计
    expect(s.meta["intent:11"]?.unread).toBe(1);
    expect(s.meta["main:0"]?.unread).toBe(0);
    // 意图列表映射(snake → camel)
    expect(s.intents).toHaveLength(1);
    expect(s.intents[0]).toMatchObject({ id: "11", state: "running", payload: '{"summary":"扫描内网"}' });
  });

  it("断线续传:error → 延时重建连接带 since=最后 seq;重放已收 seq 去重不膨胀", async () => {
    vi.useFakeTimers();
    wireBaseline();
    await useSessionsStore.getState().open("7");
    const first = EventSourceStub.last!;
    first.onmessage?.({ data: frame(6) } as MessageEvent);
    first.onmessage?.({ data: frame(7) } as MessageEvent);
    expect(useSessionsStore.getState().activities).toHaveLength(2);

    // 断线:sseLive 熄灭,store 安排重连
    first.onerror?.(new Event("error"));
    expect(useSessionsStore.getState().sseLive).toBe(false);
    expect(EventSourceStub.last).toBe(first); // 未到重连时刻,连接未重建

    await vi.advanceTimersByTimeAsync(SSE_RECONNECT_MS);
    const second = EventSourceStub.last!;
    expect(second).not.toBe(first);
    expect(first.closed).toBe(true);
    expect(second.url).toContain("since=7"); // 重连游标 = 最后收到的 seq

    // 服务端重放已收 6/7 + 新 8:去重不膨胀
    second.onmessage?.({ data: frame(6) } as MessageEvent);
    second.onmessage?.({ data: frame(7) } as MessageEvent);
    second.onmessage?.({ data: frame(8) } as MessageEvent);
    const s = useSessionsStore.getState();
    expect(s.activities).toHaveLength(3);
    expect(s.activities.map((a) => a.seq)).toEqual([6, 7, 8]);
    expect(s.sseLive).toBe(false); // 未 onopen 前仍显示断开

    // 关闭后不再重连
    useSessionsStore.getState().close();
    const after = EventSourceStub.last!;
    await vi.advanceTimersByTimeAsync(SSE_RECONNECT_MS * 3);
    expect(EventSourceStub.last).toBe(after);
  });

  it("历史页合并 + 翻页:before 锚点传参、earliestSeq/hasMore 推进", async () => {
    wireBaseline({
      historyItems: [10, 11, 12, 13, 14].map((n) => dto(n, { main_seg: 0 })),
      snapshot: 14,
      hasMore: true,
    });
    await useSessionsStore.getState().open("7");
    let s = useSessionsStore.getState();
    expect(s.activities.map((a) => a.seq)).toEqual([10, 11, 12, 13, 14]);
    expect(s.meta["main:0"]).toMatchObject({ loaded: true, hasMore: true, earliestSeq: 10 });

    // SSE 重叠帧(12 已在历史)去重 + 新帧 15
    EventSourceStub.last!.onmessage?.({ data: frame(12, { main_seg: 0 }) } as MessageEvent);
    EventSourceStub.last!.onmessage?.({ data: frame(15, { main_seg: 0 }) } as MessageEvent);
    s = useSessionsStore.getState();
    expect(s.activities.map((a) => a.seq)).toEqual([10, 11, 12, 13, 14, 15]);

    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/exploration/activity/history")) {
        expect(url).toContain("session=main%3A0");
        expect(url).toContain("before=10");
        expect(url).toContain("limit=200");
        return Promise.resolve(
          jsonResponse(200, { items: [5, 6, 7, 8, 9].map((n) => dto(n, { main_seg: 0 })), snapshot_cursor: 14, earliest_cursor: 5, has_more: false }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useSessionsStore.getState().loadHistory("main:0", 10);
    s = useSessionsStore.getState();
    expect(s.meta["main:0"]).toMatchObject({ hasMore: false, earliestSeq: 5 });
    expect(s.activities.map((a) => a.seq)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("select 未加载会话 → 懒加载历史 + 未读清零", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    EventSourceStub.last!.onmessage?.({ data: frame(6, { worker: "work#1", intent_id: "12" }) } as MessageEvent);
    expect(useSessionsStore.getState().meta["intent:12"]?.unread).toBe(1);

    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/exploration/activity/history")) {
        expect(url).toContain("session=intent%3A12");
        return Promise.resolve(jsonResponse(200, { items: [dto(1, { worker: "work#1", intent_id: "12" })], snapshot_cursor: 6, earliest_cursor: 1, has_more: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useSessionsStore.getState().select("intent:12");
    await vi.waitFor(() => expect(useSessionsStore.getState().meta["intent:12"]?.loaded).toBe(true));
    const s = useSessionsStore.getState();
    expect(s.activeKey).toBe("intent:12");
    expect(s.meta["intent:12"]?.unread).toBe(0);
    expect(s.sessions.intents["12"]).toHaveLength(2); // 历史 1 + 实时 1(已合并)
  });

  it("主会话分段映射:mainSegs newest-first + currentSeg(Phase 1 sessions 等价覆盖)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      if (url.includes("/exploration/main-sessions")) {
        return Promise.resolve(
          jsonResponse(200, {
            sessions: [
              { seq: 3, created_at: "2026-01-03T00:00:00Z" },
              { seq: 2, created_at: "2026-01-02T00:00:00Z" },
            ],
            current: 3,
          }),
        );
      }
      if (url.includes("/exploration/activity/history")) {
        historyUrls.push(url);
        return Promise.resolve(jsonResponse(200, { items: [], snapshot_cursor: 0, earliest_cursor: 0, has_more: false }));
      }
      if (url.includes("/exploration/intents")) return Promise.resolve(jsonResponse(200, []));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const historyUrls: string[] = [];
    await useSessionsStore.getState().open("7");
    const s = useSessionsStore.getState();
    expect(s.mainSegs).toEqual([
      { seq: 3, createdAt: "2026-01-03T00:00:00Z" },
      { seq: 2, createdAt: "2026-01-02T00:00:00Z" },
    ]);
    expect(s.currentSeg).toBe(3);
    expect(s.activeKey).toBe("main:3");
    expect(historyUrls.some((u) => u.includes("session=main%3A3"))).toBe(true);
  });

  it("close():关流 + 清理 + 重置状态", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    expect(useSessionsStore.getState().activities).toHaveLength(0);
    useSessionsStore.getState().close();
    expect(EventSourceStub.last!.closed).toBe(true);
    expect(useSessionsStore.getState().taskId).toBeNull();
    expect(useSessionsStore.getState().mainSegs).toEqual([]);
  });

  it("无 EventSource 环境(测试 jsdom)不崩溃:历史可用,实时流降级", async () => {
    vi.stubGlobal("EventSource", undefined);
    wireBaseline();
    await expect(useSessionsStore.getState().open("7")).resolves.toBeUndefined();
    expect(useSessionsStore.getState().taskId).toBe("7");
    expect(useSessionsStore.getState().sseLive).toBe(false);
  });
});

describe("useSessionsStore.sendMessage / stopChat", () => {
  it("带附件:先 upload(scope=task)后 chat,附件随消息体,seg=当前分段", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/chat/upload")) {
        expect(url).toContain("scope=task");
        expect(url).toContain("id=7");
        return Promise.resolve(jsonResponse(200, { attachments: [{ name: "a.txt", path: "uploads/a.txt", size: 3 }] }));
      }
      if (url.endsWith("/api/chat?task=7")) return Promise.resolve(jsonResponse(202, { mode: "llm" }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const file = new File(["abc"], "a.txt", { type: "text/plain" });
    const ok = await useSessionsStore.getState().sendMessage("分析这个文件", [file]);
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls).toHaveLength(2); // 顺序:upload 在前,chat 在后
    const [uploadCall, chatCall] = fetchMock.mock.calls;
    expect(String(uploadCall[0])).toContain("/api/chat/upload?scope=task&id=7");
    expect(uploadCall[1]?.method).toBe("POST");
    expect(uploadCall[1]?.body).toBeInstanceOf(FormData);
    expect(String(chatCall[0])).toContain("/api/chat?task=7");
    const body = JSON.parse(String(chatCall[1]?.body));
    expect(body).toEqual({
      message: "分析这个文件",
      attachments: [{ name: "a.txt", path: "uploads/a.txt", size: 3 }],
      seg: 0,
    });
    expect(useSessionsStore.getState().chatRunning).toBe(true); // mode=llm → 等待异步流
  });

  it("无附件直接发送:不调 upload;mode=rule 不置 running", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/chat?task=7")) return Promise.resolve(jsonResponse(200, { mode: "rule" }));
      if (url.includes("/api/chat/upload")) return Promise.reject(new TypeError("不该上传"));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useSessionsStore.getState().sendMessage("你好");
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(useSessionsStore.getState().chatRunning).toBe(false);
  });

  it("发送失败(409)→ 返回 false 且 error 落状态", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/chat?task=7")) return Promise.resolve(jsonResponse(409, { error: "主 Agent 正在处理上一条消息，请稍候" }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useSessionsStore.getState().sendMessage("x");
    expect(ok).toBe(false);
    expect(useSessionsStore.getState().error).toContain("主 Agent");
    expect(useSessionsStore.getState().sending).toBe(false);
  });

  it("空文本且无附件 → 不发请求", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    expect(await useSessionsStore.getState().sendMessage("  ")).toBe(false);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it("stopChat → POST /api/tasks/{id}/chat/stop 且 running 复位", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    useSessionsStore.setState({ chatRunning: true });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "stopping" }));
    await useSessionsStore.getState().stopChat();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/tasks/7/chat/stop");
    expect(useSessionsStore.getState().chatRunning).toBe(false);
  });

  // —— Phase 1 chatStore 迁移断言(Ruling-2:任务域对话归属 sessions tab)——
  // 一轮结束信号:result(正常完成)或 is_error 的 text(主 Agent 出错,上游不发
  // result);二者都把 chatRunning 复位,否则任务对话输入永久冻结。
  it("mainagent result 帧 → chatRunning 复位(Phase 1 chatStore 迁移)", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    useSessionsStore.setState({ chatRunning: true });
    EventSourceStub.last!.onmessage?.({
      data: JSON.stringify({ seq: 9, worker: "mainagent", kind: "result", summary: "结论", is_error: false, ts: "2026-01-01T00:00:00Z", main_seg: 0 }),
    } as MessageEvent);
    expect(useSessionsStore.getState().chatRunning).toBe(false);
    expect(useSessionsStore.getState().activities.some((a) => a.kind === "result")).toBe(true);
  });

  it("mainagent 出错(text + is_error)→ chatRunning 复位(Phase 1 chatStore 迁移)", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    useSessionsStore.setState({ chatRunning: true });
    EventSourceStub.last!.onmessage?.({
      data: JSON.stringify({ seq: 10, worker: "mainagent", kind: "text", summary: "（主 Agent 出错：bad key）", is_error: true, ts: "2026-01-01T00:00:00Z", main_seg: 0 }),
    } as MessageEvent);
    expect(useSessionsStore.getState().chatRunning).toBe(false);
  });
});

describe("useSessionsStore.controlIntent(意图级控制 pause|resume|cancel)", () => {
  it("pause/resume/cancel:method/URL/body 断言 + 本地状态补丁", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { state: "paused" }));

    expect(await useSessionsStore.getState().controlIntent("11", "pause")).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/tasks/7/intents/11/control");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "pause" });
    expect(useSessionsStore.getState().intents[0]?.state).toBe("paused");

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { state: "open" }));
    expect(await useSessionsStore.getState().controlIntent("11", "resume")).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "resume" });
    expect(useSessionsStore.getState().intents[0]?.state).toBe("open");

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { state: "deleted" }));
    expect(await useSessionsStore.getState().controlIntent("11", "cancel", { reason: "超出范围" })).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "cancel", reason: "超出范围", mode: "soft" });
    expect(useSessionsStore.getState().intents[0]?.state).toBe("deleted");
  });

  it("hard cancel(真删除)→ 意图从列表移除", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { state: "", deleted: { intents: 1, facts: 2, findings: 0 } }));
    expect(await useSessionsStore.getState().controlIntent("11", "cancel", { reason: "误报", hard: true })).toBe(true);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "cancel", reason: "误报", mode: "hard" });
    expect(useSessionsStore.getState().intents).toHaveLength(0);
  });

  it("cancel 缺原因 → 拒绝且不发请求", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    expect(await useSessionsStore.getState().controlIntent("11", "cancel")).toBe(false);
    expect(useSessionsStore.getState().error).toContain("原因");
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it("server 409 → false 且 error 透出", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "仅运行中的意图可以暂停" }));
    expect(await useSessionsStore.getState().controlIntent("11", "pause")).toBe(false);
    expect(useSessionsStore.getState().error).toContain("仅运行中");
    expect(useSessionsStore.getState().controllingId).toBeNull();
  });
});

describe("useSessionsStore.newMainSession(新建主会话分段)", () => {
  it("POST main-session/new → 分段置顶 + 切到新段", async () => {
    wireBaseline();
    await useSessionsStore.getState().open("7");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/exploration/main-session/new")) {
        return Promise.resolve(jsonResponse(200, { seq: 4, created_at: "2026-01-04T00:00:00Z", current: 4 }));
      }
      if (url.includes("/exploration/activity/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], snapshot_cursor: 0, earliest_cursor: 0, has_more: false }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    expect(await useSessionsStore.getState().newMainSession()).toBe(true);
    const s = useSessionsStore.getState();
    expect(s.mainSegs[0]).toEqual({ seq: 4, createdAt: "2026-01-04T00:00:00Z" });
    expect(s.currentSeg).toBe(4);
    expect(s.activeKey).toBe("main:4");
  });
});
