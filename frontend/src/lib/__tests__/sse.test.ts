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
  constructor(url: string) {
    this.url = url;
    EventSourceStub.last = this;
  }
  close() {
    this.closed = true;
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
