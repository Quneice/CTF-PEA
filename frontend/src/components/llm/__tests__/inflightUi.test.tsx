// @vitest-environment jsdom
// inflightUi.test.tsx — LLM 在途视图的组件契约:
// - MessageList.runningHint:running 时用 hint 文案替代朴素「处理中…」,缺省回退
// - InflightCard:行渲染(配置/模型、发起者、会话、状态、耗时)、连接中>30s 警示、
//   空态文案、挂载 acquire / 卸载 release(引用计数轮询生命周期)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import MessageList from "@/components/chat/MessageList";
import InflightCard from "@/components/llm/InflightCard";
import { useInflightStore, type InflightCall } from "@/stores/useInflightStore";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function ago(seconds: number): string {
  return new Date(Date.now() - seconds * 1000).toISOString();
}

function call(extra: Partial<InflightCall> = {}): InflightCall {
  return {
    sessionId: "conv-1",
    worker: "auto",
    taskId: "",
    profile: "lin",
    model: "deepseek-v4-pro",
    state: "streaming",
    startedAt: ago(5),
    ...extra,
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom 未实现(MessageList 自动滚动)
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(jsonResponse(200, { calls: [] }));
  useInflightStore.setState({ calls: [] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MessageList runningHint", () => {
  const base = { messages: [], agents: [], fetchDetail: async () => "" };

  it("running 时渲染 hint 文案(模型/状态/耗时)", () => {
    render(<MessageList {...base} running runningHint="处理中 · lin/deepseek-v4-pro · 生成中 · 已 39s" />);
    expect(screen.getByText("处理中 · lin/deepseek-v4-pro · 生成中 · 已 39s")).toBeTruthy();
  });

  it("无 hint 回退朴素「处理中…」", () => {
    render(<MessageList {...base} running />);
    expect(screen.getByText("处理中…")).toBeTruthy();
  });

  it("非 running 不渲染状态行", () => {
    render(<MessageList {...base} running={false} runningHint="处理中 · x" />);
    expect(screen.queryByText("处理中 · x")).toBeNull();
  });
});

describe("InflightCard", () => {
  it("渲染在途调用行:配置/模型、发起者、会话、状态、耗时", () => {
    useInflightStore.setState({
      calls: [
        call(),
        call({ sessionId: "exp3-worker-i1", worker: "worker", profile: "", model: "m2", state: "connecting", startedAt: ago(2) }),
      ],
    });
    render(<InflightCard />);
    expect(screen.getByText("lin/deepseek-v4-pro")).toBeTruthy();
    expect(screen.getByText("m2")).toBeTruthy();
    expect(screen.getByText("conv-1")).toBeTruthy();
    expect(screen.getByText("exp3-worker-i1")).toBeTruthy();
    expect(screen.getByText("生成中")).toBeTruthy();
    expect(screen.getByText("连接中")).toBeTruthy();
    expect(screen.getAllByText(/^已 \d+s$/).length).toBe(2);
  });

  it("连接中超过 30s 标警示(疑似排队/限流)", () => {
    useInflightStore.setState({ calls: [call({ state: "connecting", startedAt: ago(45) })] });
    render(<InflightCard />);
    expect(screen.getByText("疑似排队/限流")).toBeTruthy();
  });

  it("空态:当前无进行中的调用", () => {
    useInflightStore.setState({ calls: [] });
    render(<InflightCard />);
    expect(screen.getByText("当前无进行中的调用")).toBeTruthy();
  });

  it("挂载 acquire 启动轮询,卸载 release 停链", async () => {
    const { unmount } = render(<InflightCard />);
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/llm/inflight"))).toBe(true));
    unmount();
    await new Promise((r) => setTimeout(r, 50)); // 等可能的下一跳窗口
    const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/llm/inflight")).length;
    await new Promise((r) => setTimeout(r, 1100));
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/llm/inflight")).length).toBe(calls);
  });
});
