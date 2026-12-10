import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRetestsStore } from "../useRetestsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useRetestsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useRetestsStore(复测记录)", () => {
  it("start 发起复测:POST body {notes},结果插入列表首位并返回 created", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/retests" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ notes: "修复后验证" });
        expect(init.headers && (init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
        return Promise.resolve(
          jsonResponse(200, {
            retest: { id: 9, finding_id: 42, conversation_id: 77, status: "pending", verdict: "", notes: "修复后验证" },
            created: true,
          }),
        );
      }
      if (url === "/api/exploration/findings/42/retests") {
        return Promise.resolve(jsonResponse(200, { retests: [] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const created = await useRetestsStore.getState().start("42", " 修复后验证 ");
    expect(created).toBe(true);
    const s = useRetestsStore.getState();
    expect(s.starting).toBe(false);
    expect(s.startError).toBeNull();
    expect(s.items[0].id).toBe("9");
    expect(s.items[0].findingId).toBe("42");
    expect(s.items[0].conversationId).toBe(77);
  });

  it("start 失败 → startError,不写入 items", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/retests") && !url.includes("active")) {
        return Promise.resolve(jsonResponse(409, { error: "漏洞复测 Agent 不存在或未启用", code: "http_409" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const created = await useRetestsStore.getState().start("42", "");
    expect(created).toBeNull();
    expect(useRetestsStore.getState().startError).toBe("漏洞复测 Agent 不存在或未启用");
    expect(useRetestsStore.getState().items).toEqual([]);
  });

  it("load 拉取单个漏洞的复测记录并映射字段", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        retests: [
          {
            id: 3,
            finding_id: 42,
            conversation_id: null,
            status: "completed",
            verdict: "reproduced",
            notes: "",
            summary: "仍然复现",
            evidence: "### 证据",
            error: "",
            created_at: "2026-11-22T08:00:00Z",
          },
        ],
      }),
    );
    await useRetestsStore.getState().load("42");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/exploration/findings/42/retests");
    const s = useRetestsStore.getState();
    expect(s.items).toHaveLength(1);
    expect(s.items[0].status).toBe("completed");
    expect(s.items[0].verdict).toBe("reproduced");
    expect(s.items[0].conversationId).toBeNull();
    expect(s.itemsFindingId).toBe("42");
  });

  it("loadActive 拉取全局进行中的复测(finding_id 保持字符串)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        retests: [{ id: 5, finding_id: "42", conversation_id: 77, status: "running" }],
      }),
    );
    await useRetestsStore.getState().loadActive();
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/exploration/findings/retests/active");
    const s = useRetestsStore.getState();
    expect(s.active).toEqual([{ id: "5", findingId: "42", conversationId: 77, status: "running" }]);
  });

  it("loadActive 失败降级为空表(active 轮询尽力而为)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "http_500" }));
    await useRetestsStore.getState().loadActive();
    expect(useRetestsStore.getState().active).toEqual([]);
  });
});
