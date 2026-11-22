import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSSE } from "../sse";
import { setApiBase, setApiToken } from "../api";

class EventSourceStub {
  static last: EventSourceStub | null = null;
  url: string;
  readyState = 0;
  closed = false;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onopen: ((ev: Event) => void) | null = null;
  listeners = new Map<string, ((ev: MessageEvent) => void)[]>();
  constructor(url: string) {
    this.url = url;
    EventSourceStub.last = this;
  }
  close() {
    this.closed = true;
  }
  addEventListener(type: string, cb: (ev: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(cb);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, cb: (ev: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    this.listeners.set(type, arr.filter((f) => f !== cb));
  }
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken("jwt-sse");
  vi.stubGlobal("EventSource", EventSourceStub as unknown as typeof EventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
  EventSourceStub.last = null;
});

describe("openSSE", () => {
  it("以 ?token= 附带鉴权并保留既有查询参数", () => {
    openSSE("/api/events/stream?task_id=7", () => {});
    const es = EventSourceStub.last!;
    expect(es.url).toBe("http://127.0.0.1:18787/api/events/stream?task_id=7&token=jwt-sse");
  });

  it("无查询参数时以 ? 连接 token", () => {
    openSSE("/api/events/stream", () => {});
    expect(EventSourceStub.last!.url).toBe("http://127.0.0.1:18787/api/events/stream?token=jwt-sse");
  });

  it("onmessage 的 JSON data 解析后交给 onEvent", () => {
    const seen: unknown[] = [];
    openSSE("/api/events/stream", (d) => seen.push(d));
    const es = EventSourceStub.last!;
    es.onmessage?.({ data: JSON.stringify({ kind: "log", line: "hi" }) } as MessageEvent);
    expect(seen).toEqual([{ kind: "log", line: "hi" }]);
  });

  it("非 JSON data 以原始字符串透传", () => {
    const seen: unknown[] = [];
    openSSE("/api/events/stream", (d) => seen.push(d));
    EventSourceStub.last!.onmessage?.({ data: "plain-text" } as MessageEvent);
    expect(seen).toEqual(["plain-text"]);
  });

  it("返回的清理函数关闭 EventSource", () => {
    const close = openSSE("/api/events/stream", () => {});
    const es = EventSourceStub.last!;
    expect(es.closed).toBe(false);
    close();
    expect(es.closed).toBe(true);
  });
});

// ---- Task 2 扩展:since 续传 / 命名事件 / onOpen ----

describe("openSSE opts", () => {
  it("since 拼进查询串(带既有查询参数)", () => {
    openSSE("/api/exploration/activity/stream?task=t1", () => {}, { since: 42 });
    expect(EventSourceStub.last!.url).toBe(
      "http://127.0.0.1:18787/api/exploration/activity/stream?task=t1&token=jwt-sse&since=42",
    );
  });

  it("since 支持字符串(Last-Event-ID 形态)", () => {
    openSSE("/api/events/stream", () => {}, { since: "evt-9" });
    expect(EventSourceStub.last!.url).toBe(
      "http://127.0.0.1:18787/api/events/stream?token=jwt-sse&since=evt-9",
    );
  });

  it("since=0 也拼进查询串", () => {
    openSSE("/api/events/stream", () => {}, { since: 0 });
    expect(EventSourceStub.last!.url).toContain("&since=0");
  });

  it("events 按名 addEventListener 并分发(带事件名,非 JSON 透传)", () => {
    const seen: [unknown, string][] = [];
    openSSE("/api/side-questions/req-1/events", (d, e) => seen.push([d, e]), {
      events: ["snapshot", "cleared"],
    });
    const es = EventSourceStub.last!;
    // 按名监听时不再挂默认 message
    expect(es.onmessage).toBeNull();
    expect(es.listeners.get("snapshot")!.length).toBe(1);
    expect(es.listeners.get("cleared")!.length).toBe(1);
    es.listeners.get("snapshot")![0]({ data: JSON.stringify({ ordinal: 1 }) } as MessageEvent);
    es.listeners.get("cleared")![0]({ data: "ok" } as MessageEvent);
    expect(seen).toEqual([
      [{ ordinal: 1 }, "snapshot"],
      ["ok", "cleared"],
    ]);
  });

  it("旧两参调用只收 message,事件名为 message,不注册命名监听", () => {
    const seen: [unknown, string][] = [];
    openSSE("/api/events/stream", (d, e) => seen.push([d, e]));
    const es = EventSourceStub.last!;
    expect(es.onmessage).not.toBeNull();
    es.onmessage?.({ data: "1" } as MessageEvent);
    expect(seen).toEqual([[1, "message"]]);
    expect([...es.listeners.keys()]).toEqual([]);
  });

  it("onOpen 在连接打开时触发一次回调", () => {
    const onOpen = vi.fn();
    openSSE("/api/events/stream", () => {}, { onOpen });
    expect(onOpen).not.toHaveBeenCalled();
    EventSourceStub.last!.onopen?.({} as Event);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("清理函数解绑命名监听并关闭连接", () => {
    const close = openSSE("/api/events/stream", () => {}, { events: ["snapshot"] });
    const es = EventSourceStub.last!;
    expect(es.listeners.get("snapshot")!.length).toBe(1);
    close();
    expect(es.closed).toBe(true);
    expect(es.listeners.get("snapshot")!.length).toBe(0);
  });

  it("无 opts 时行为与旧签名一致:只挂 onmessage", () => {
    openSSE("/api/events/stream", () => {});
    const es = EventSourceStub.last!;
    expect(es.onmessage).not.toBeNull();
    expect(es.onopen).toBeNull();
    expect(es.listeners.size).toBe(0);
  });
});
