// inflight.test.ts — useInflightStore 契约:GET /api/llm/inflight 的引用计数轮询。
// - acquire(tag)/release(tag) 配对;消费者集合非空才有轮询链,归零即停(清快照)
// - 同标签重复 acquire 幂等(一条链);不同标签共享同一条链(不叠加)
// - snake_case → camelCase 映射;瞬时失败吞掉继续轮询(与 chat store 同语义)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInflightStore } from "../useInflightStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function inflightDTO(extra: Record<string, unknown> = {}) {
  return {
    session_id: "conv-1",
    worker: "auto",
    task_id: "",
    profile: "lin",
    model: "deepseek-v4-pro",
    state: "streaming",
    started_at: "2026-11-23T06:40:21Z",
    ...extra,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useInflightStore.setState({ calls: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useInflightStore 引用计数轮询", () => {
  it("acquire 启动轮询并映射 camelCase;release 归零停轮询并清快照", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(jsonResponse(200, { calls: [inflightDTO()] }));
    useInflightStore.getState().acquire("chat");
    await vi.advanceTimersByTimeAsync(0);
    expect(useInflightStore.getState().calls).toEqual([
      {
        sessionId: "conv-1",
        worker: "auto",
        taskId: "",
        profile: "lin",
        model: "deepseek-v4-pro",
        state: "streaming",
        startedAt: "2026-11-23T06:40:21Z",
      },
    ]);
    useInflightStore.getState().release("chat");
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock.mock.calls).toHaveLength(0);
    expect(useInflightStore.getState().calls).toEqual([]);
  });

  it("多消费者共享一条轮询链:acquire 立即首跳 + 每秒一跳,归零前持续", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(jsonResponse(200, { calls: [] }));
    useInflightStore.getState().acquire("chat");
    useInflightStore.getState().acquire("panel");
    useInflightStore.getState().acquire("panel"); // 同标签幂等
    // 5 秒窗口 = 立即首跳 + 5 个整秒跳 = 6
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/llm/inflight")).length).toBe(6);
    // 释放一个消费者后仍继续(另一个还在)
    useInflightStore.getState().release("chat");
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/llm/inflight")).length).toBe(2);
    // 收尾释放干净,不给后续测试留泄漏的消费者
    useInflightStore.getState().release("panel");
  });

  it("请求失败吞掉并继续轮询(不停链)", async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError("network down"));
    useInflightStore.getState().acquire("panel");
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(useInflightStore.getState().calls).toEqual([]);
  });
});
