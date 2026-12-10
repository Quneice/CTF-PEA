import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskDetailStore } from "../useTaskDetailStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskDetailStore.setState({
    taskId: null,
    overview: null,
    sessions: [],
    currentSession: 0,
    findings: [],
    loading: false,
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTaskDetailStore.open(三 tab 数据装配)", () => {
  it("并行装配 overview / sessions / findings", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/7")) {
        return Promise.resolve(
          jsonResponse(200, {
            id: "7",
            name: "详情任务",
            description: "d",
            goal: "g",
            status: "running",
            goals_total: 3,
            goals_met: 1,
            findings: { critical: 1, high: 2, medium: 0, low: 0 },
            tokens: { input_tokens: 1, output_tokens: 2 },
          }),
        );
      }
      if (url.includes("/exploration/main-sessions")) {
        return Promise.resolve(
          jsonResponse(200, {
            sessions: [
              { seq: 2, created_at: "2026-11-21T09:00:00Z" },
              { seq: 1, created_at: "2026-11-21T08:00:00Z" },
            ],
            current: 2,
          }),
        );
      }
      if (url.includes("/exploration/findings?task=7")) {
        return Promise.resolve(
          jsonResponse(200, [
            { id: "n1", vulnclass: "sqli", severity: "high", status: "confirmed", summary: "注入", ts: "" },
          ]),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskDetailStore.getState().open("7");
    const s = useTaskDetailStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.overview?.name).toBe("详情任务");
    expect(s.overview?.findingsTotal).toBe(3);
    expect(s.sessions.map((x) => x.seq)).toEqual([2, 1]); // newest-first 原样
    expect(s.currentSession).toBe(2);
    expect(s.findings).toHaveLength(1);
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("findings 空数组(任务无发现)与 sessions 空 → 空态", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/8")) {
        return Promise.resolve(jsonResponse(200, { id: "8", status: "created", findings: {} }));
      }
      if (url.includes("/main-sessions")) return Promise.resolve(jsonResponse(200, { sessions: [], current: 0 }));
      return Promise.resolve(jsonResponse(200, []));
    });
    await useTaskDetailStore.getState().open("8");
    const s = useTaskDetailStore.getState();
    expect(s.sessions).toEqual([]);
    expect(s.currentSession).toBe(0);
    expect(s.findings).toEqual([]);
    expect(s.overview?.findingsTotal).toBe(0);
  });

  it("overview 404 → error", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/404")) {
        return Promise.resolve(jsonResponse(404, { error: "task not found", code: "http_404" }));
      }
      if (url.includes("/main-sessions")) return Promise.resolve(jsonResponse(200, { sessions: [], current: 0 }));
      return Promise.resolve(jsonResponse(200, []));
    });
    await useTaskDetailStore.getState().open("404");
    expect(useTaskDetailStore.getState().error).toBeTruthy();
  });

  it("control(pause/resume)后刷新 overview", async () => {
    let paused = false;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/7/control")) {
        expect(JSON.parse(String(init?.body))).toEqual({ action: "pause" });
        paused = true;
        return Promise.resolve(jsonResponse(200, { id: "7", paused: true, status: "paused" }));
      }
      if (url.endsWith("/api/tasks/7")) {
        return Promise.resolve(jsonResponse(200, { id: "7", status: paused ? "paused" : "running", findings: {} }));
      }
      if (url.includes("/main-sessions")) return Promise.resolve(jsonResponse(200, { sessions: [], current: 0 }));
      return Promise.resolve(jsonResponse(200, []));
    });
    await useTaskDetailStore.getState().open("7");
    expect(useTaskDetailStore.getState().overview?.status).toBe("running");
    await useTaskDetailStore.getState().control("pause");
    expect(useTaskDetailStore.getState().overview?.status).toBe("paused");
  });
});
