// @vitest-environment jsdom
// LogsPage 测试 — 历史回溯 UI 入口(审查修复 Important-1 的回归钉):
// 「加载更早日志」按钮常显(hasMore 初始 true),不依赖先成功 loadHistory 一次;
// 点击触发 GET /api/logs/history;服务端 has_more=false 后按钮禁用并改文案。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import LogsPage from "../LogsPage";
import { useLogsStore } from "@/stores/useLogsStore";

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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("EventSource", EventSourceStub as unknown as typeof EventSource);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  EventSourceStub.last = null;
  // jsdom 未实现 scrollIntoView(自动滚动 effect 用到)
  Element.prototype.scrollIntoView = vi.fn();
  useLogsStore.getState().close();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  EventSourceStub.last = null;
  useLogsStore.getState().close();
});

describe("LogsPage — 历史回溯入口", () => {
  it("初始按钮可达(无需先成功一次),点击触发 GET /api/logs/history", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/logs/history")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [{ db_id: 499, ts: "2026-01-01T00:00:00Z", level: "info", tag: "pg", text: "更早 499" }],
            has_more: false,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });

    render(<LogsPage />);
    const button = screen.getByRole("button", { name: "加载更早日志" });
    expect(button).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false); // 初始可达

    fireEvent.click(button);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/logs/history"))).toBe(true);
    });
  });

  it("服务端 has_more=false 后按钮禁用并显示「没有更早日志」", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).includes("/api/logs/history")
        ? Promise.resolve(jsonResponse(200, { items: [], has_more: false }))
        : Promise.reject(new TypeError("unexpected " + String(input).slice(0, 40))),
    );

    render(<LogsPage />);
    fireEvent.click(screen.getByRole("button", { name: "加载更早日志" }));
    await waitFor(() => {
      const after = screen.getByRole("button", { name: "没有更早日志" }) as HTMLButtonElement;
      expect(after.disabled).toBe(true);
    });
  });
});
