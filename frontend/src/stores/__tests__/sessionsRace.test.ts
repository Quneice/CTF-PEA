// sessionsRace.test.ts — useSessionsStore 写操作切任务竞态守卫(终审 I-5):
// newMainSession / sendMessage / stopChat / controlIntent 四处入口在 await 后校验
// taskId,挂起期间切任务时旧任务的响应不得写入新任务状态(newMainSession 最重:
// 分段表无轮询自愈)。参照 chatUpgradeRace.test.ts 模式;变异验证:去掉守卫 → 全红。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionsStore } from "../useSessionsStore";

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

/** 任务 7 的写操作挂起 50ms;其余按任务基线即时响应。 */
function wireRace(opts: { status9?: { running: boolean }; intents9?: unknown[] } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // —— 任务 7 写操作:全部挂起 ——
    if (url.endsWith("/api/chat?task=7") && method === "POST") {
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(202, { mode: "llm" })), 50));
    }
    if (url.includes("/api/chat/upload") && url.includes("id=7")) {
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { attachments: [{ name: "a.txt", path: "uploads/a.txt", size: 1 }] })), 50));
    }
    if (url.includes("/exploration/main-session/new") && url.includes("task=7")) {
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { seq: 4, created_at: "2026-01-04T00:00:00Z", current: 4 })), 50));
    }
    if (url.endsWith("/api/tasks/7/chat/stop")) {
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { status: "stopping" })), 50));
    }
    if (url.endsWith("/api/tasks/7/intents/11/control")) {
      return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(200, { state: "paused" })), 50));
    }
    // —— 任务 7 引导端点:即时 ——
    if (url.includes("/api/tasks/7/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
    if (url.includes("/exploration/main-sessions")) {
      return Promise.resolve(jsonResponse(200, { sessions: [{ seq: 0, created_at: "2026-01-01T00:00:00Z" }], current: 0 }));
    }
    if (url.includes("/exploration/activity/history")) {
      return Promise.resolve(jsonResponse(200, { items: [], snapshot_cursor: 5, earliest_cursor: 0, has_more: false }));
    }
    if (url.includes("/exploration/intents")) {
      const rows = url.includes("task=9") ? (opts.intents9 ?? []) : [{ id: "11", payload: "x", state: "running", origin: "planner", ts: "2026-01-01T00:00:00Z" }];
      return Promise.resolve(jsonResponse(200, rows));
    }
    // —— 任务 9 写操作:即时(新任务的正常路径不受影响) ——
    if (url.includes("/api/chat?task=9")) return Promise.resolve(jsonResponse(202, { mode: "llm" }));
    if (url.includes("/api/chat/upload") && url.includes("id=9")) {
      return Promise.resolve(jsonResponse(200, { attachments: [] }));
    }
    if (url.includes("/exploration/main-session/new")) {
      return Promise.resolve(jsonResponse(200, { seq: 1, created_at: "2026-01-02T00:00:00Z", current: 1 }));
    }
    if (url.includes("/chat/stop") || url.includes("/intents/11/control")) {
      return Promise.resolve(jsonResponse(200, { state: "paused" }));
    }
    if (url.includes("/api/tasks/9/chat/status")) {
      return Promise.resolve(jsonResponse(200, opts.status9 ?? { running: false }));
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

describe("useSessionsStore 写操作切任务竞态守卫(I-5)", () => {
  it("sendMessage 挂起期间切任务:旧任务 202(llm)不把 running 挂到新任务", async () => {
    wireRace();
    await useSessionsStore.getState().open("7");
    vi.useFakeTimers();
    const p = useSessionsStore.getState().sendMessage("旧任务的消息");
    await useSessionsStore.getState().open("9"); // 切换:status9 running:false
    await vi.advanceTimersByTimeAsync(50); // 放行任务 7 的 202
    expect(await p).toBe(false);
    const s = useSessionsStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.sending).toBe(false);
    expect(s.chatRunning).toBe(false); // 守卫生效:llm 202 不污染新任务(无守卫会被置 true)
  });

  it("sendMessage 失败路径:旧任务 409 的 error 不落新任务状态", async () => {
    wireRace();
    await useSessionsStore.getState().open("7");
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/chat?task=7") && (init?.method ?? "GET") === "POST") {
        return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(409, { error: "旧任务的冲突" })), 50));
      }
      if (url.includes("/chat/status")) return Promise.resolve(jsonResponse(200, { running: false }));
      if (url.includes("/exploration/main-sessions")) {
        return Promise.resolve(jsonResponse(200, { sessions: [], current: 0 }));
      }
      if (url.includes("/exploration/activity/history")) {
        return Promise.resolve(jsonResponse(200, { items: [], snapshot_cursor: 0, earliest_cursor: 0, has_more: false }));
      }
      if (url.includes("/exploration/intents")) return Promise.resolve(jsonResponse(200, []));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    vi.useFakeTimers();
    const p = useSessionsStore.getState().sendMessage("旧任务的消息");
    await useSessionsStore.getState().open("9");
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBe(false);
    const s = useSessionsStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.error).toBeNull(); // 旧任务错误不落地
    expect(s.sending).toBe(false);
  });

  it("upload 挂起期间切任务:不把旧任务的消息/附件发到新任务域", async () => {
    wireRace();
    await useSessionsStore.getState().open("7");
    const file = new File(["x"], "a.txt", { type: "text/plain" });
    vi.useFakeTimers();
    const p = useSessionsStore.getState().sendMessage("带附件的消息", [file]);
    await useSessionsStore.getState().open("9");
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBe(false);
    // 守卫在 upload 后截断:任何 POST /api/chat?task=9 都不该发生
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/api/chat?task=9"))).toBe(false);
    expect(useSessionsStore.getState().sending).toBe(false);
  });

  it("newMainSession 挂起期间切任务:旧任务新分段不写进新任务分段表(无轮询自愈)", async () => {
    wireRace();
    await useSessionsStore.getState().open("7");
    vi.useFakeTimers();
    const p = useSessionsStore.getState().newMainSession();
    await useSessionsStore.getState().open("9");
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBe(false);
    const s = useSessionsStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.mainSegs).toEqual([{ seq: 0, createdAt: "2026-01-01T00:00:00Z" }]); // 仍是任务 9 自己的分段
    expect(s.currentSeg).toBe(0); // seq 4 不得混入
    expect(s.activeKey).toBe("main:0");
    expect(s.creatingMain).toBe(false);
  });

  it("stopChat 挂起期间切任务:不复位新任务的 chatRunning", async () => {
    wireRace({ status9: { running: true } }); // 任务 9 正在对话
    await useSessionsStore.getState().open("7");
    useSessionsStore.setState({ chatRunning: true });
    vi.useFakeTimers();
    const p = useSessionsStore.getState().stopChat();
    await useSessionsStore.getState().open("9");
    expect(useSessionsStore.getState().chatRunning).toBe(true); // open 已按 status9 置 true
    await vi.advanceTimersByTimeAsync(50); // 放行任务 7 的 stop 200
    await p;
    const s = useSessionsStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.chatRunning).toBe(true); // 守卫生效:旧任务 stop 不熄灭新任务的运行态
    expect(s.stopping).toBe(false);
  });

  it("controlIntent 挂起期间切任务:旧任务意图补丁不写新任务列表", async () => {
    wireRace({ intents9: [{ id: "11", payload: "新任务意图", state: "running", origin: "planner", ts: "2026-01-02T00:00:00Z" }] });
    await useSessionsStore.getState().open("7");
    vi.useFakeTimers();
    const p = useSessionsStore.getState().controlIntent("11", "pause");
    await useSessionsStore.getState().open("9");
    await vi.advanceTimersByTimeAsync(50);
    expect(await p).toBe(false);
    const s = useSessionsStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.intents[0]?.state).toBe("running"); // paused 补丁不得落到任务 9 的同 id 意图
    expect(s.controllingId).toBeNull(); // open(9) 已复位,守卫不再误置
  });
});
