import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDashboardStore } from "../useDashboardStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useDashboardStore.setState({ stats: null, tasks: [], loading: false, error: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDashboardStore.load", () => {
  it("并行拉取 /api/stats 与 /api/tasks 并聚合", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stats")) {
        return Promise.resolve(
          jsonResponse(200, { engine_mode: "idle", llm_configured: true, traffic: 42, traffic_enabled: true, assets: 7 }),
        );
      }
      if (url.includes("/api/tasks")) {
        return Promise.resolve(
          jsonResponse(200, {
            active: "",
            tasks: [
              {
                id: "t1",
                name: "演示任务",
                status: "done",
                created_at: "2026-11-20T10:00:00Z",
                created_unix: 1763632800,
                findings: { critical: 1, high: 2, medium: 3, low: 4 },
              },
              {
                id: "t2",
                name: "",
                status: "running",
                created_at: "2026-11-21T08:00:00Z",
                created_unix: 1763712000,
                findings: { critical: 0, high: 1, medium: 0, low: 0 },
              },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useDashboardStore.getState().load();
    const s = useDashboardStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.stats).toEqual({ engineMode: "idle", llmConfigured: true, traffic: 42, assets: 7 });
    expect(s.tasks).toHaveLength(2);
    // findings_total 聚合四档严重度;未命名任务回退显示名(t2 最近在前)
    expect(s.tasks[1].findingsTotal).toBe(10);
    expect(s.tasks[0].findingsTotal).toBe(1);
    expect(s.tasks[0].name).toBe("未命名任务");
    // 最近任务在前(created_unix 倒序)
    expect(s.tasks[0].id).toBe("t2");
  });

  it("空库:stats 无任务字段 + tasks 为空 → 空态无错误", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stats")) {
        return Promise.resolve(jsonResponse(200, { engine_mode: "idle", llm_configured: false }));
      }
      return Promise.resolve(jsonResponse(200, { tasks: [], active: "" }));
    });
    await useDashboardStore.getState().load();
    const s = useDashboardStore.getState();
    expect(s.error).toBeNull();
    expect(s.tasks).toEqual([]);
    expect(s.stats?.traffic).toBe(0); // 缺省回退 0
    expect(s.stats?.assets).toBe(0);
  });

  it("stats 失败 → error 且 loading 复位", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "boom", code: "internal" })));
    await useDashboardStore.getState().load();
    const s = useDashboardStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeTruthy();
  });
});
