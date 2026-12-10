import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTasksStore } from "../useTasksStore";

// Task 3:批量控制(/tasks/control/batch,仅 pause|resume——server 无任务级 cancel/stop 端点)+ 服务端分页参数。
// server 契约参照 server/task_control.go:301 与 server/server.go:1378,均只收 {task_ids, action:"pause"|"resume"}。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function rawTask(id: string, status: string) {
  return {
    id,
    name: `任务${id}`,
    status,
    created_unix: 1763712000,
    created_at: "2026-11-21T08:00:00Z",
    findings: { critical: 0, high: 0, medium: 0, low: 0 },
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTasksStore.setState({
    tasks: [],
    loading: false,
    error: null,
    statusFilter: "all",
    page: 1,
    limit: 20,
    total: 0,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTasksStore.batchControl", () => {
  it("batchControl(ids, 'pause') → POST /api/tasks/control/batch {task_ids, action} → 刷新列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/tasks/control/batch")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ task_ids: ["1", "2"], action: "pause" });
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              { id: "1", ok: true, queued: false },
              { id: "2", ok: true, queued: true },
            ],
          }),
        );
      }
      if (url.split("?")[0].endsWith("/api/tasks")) {
        return Promise.resolve(
          jsonResponse(200, { tasks: [rawTask("1", "paused"), rawTask("2", "queued")], active: "" }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const r = await useTasksStore.getState().batchControl(["1", "2"], "pause");
    expect(r).toEqual({ ok: 2, failed: 0 });
    expect(useTasksStore.getState().tasks[0].status).toBe("paused");
  });

  it("部分失败 → 汇总 ok/failed", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/tasks/control/batch")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              { id: "1", ok: true },
              { id: "404", ok: false, error: "task not found" },
            ],
          }),
        );
      }
      if (url.split("?")[0].endsWith("/api/tasks")) {
        return Promise.resolve(jsonResponse(200, { tasks: [rawTask("1", "paused")], active: "" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const r = await useTasksStore.getState().batchControl(["1", "404"], "resume");
    expect(r).toEqual({ ok: 1, failed: 1 });
  });

  it("'stop' 不是合法 action(类型收窄为 pause|resume)→ 即便绕过类型 server 也 400 → error 且 {ok:0, failed:n}", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/tasks/control/batch")) {
        expect(init?.method).toBe("POST");
        // server/task_control.go:301:非 pause|resume 一律 400
        expect(JSON.parse(String(init?.body))).toEqual({ task_ids: ["1", "2"], action: "stop" });
        return Promise.resolve(jsonResponse(400, { error: "action must be pause|resume", code: "bad_request" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    // @ts-expect-error 'stop' 已从 BatchControlAction 收窄移除,运行时兜底走 400 错误分支
    const r = await useTasksStore.getState().batchControl(["1", "2"], "stop");
    expect(r).toEqual({ ok: 0, failed: 2 });
    expect(useTasksStore.getState().error).toBe("action must be pause|resume");
  });

  it("网络失败 → error 且返回 {ok:0, failed:ids.length}", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(400, { error: "action must be pause|resume", code: "bad_request" })),
    );
    const r = await useTasksStore.getState().batchControl(["1"], "pause");
    expect(r).toEqual({ ok: 0, failed: 1 });
    expect(useTasksStore.getState().error).toBeTruthy();
  });
});

describe("useTasksStore 分页", () => {
  it("默认 load 携带 ?page=1&limit=20,total 记录总数", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain("/api/tasks?page=1&limit=20");
      return Promise.resolve(jsonResponse(200, { tasks: [rawTask("1", "running"), rawTask("2", "done")], active: "" }));
    });
    await useTasksStore.getState().load();
    expect(useTasksStore.getState().total).toBe(2);
  });

  it("setPage(3) → load 携带 ?page=3&limit=20", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain("/api/tasks?page=3&limit=20");
      return Promise.resolve(jsonResponse(200, { tasks: [], active: "" }));
    });
    await useTasksStore.getState().setPage(3);
    expect(useTasksStore.getState().page).toBe(3);
  });

  it("limit 变更 → load 携带新 limit", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      expect(String(input)).toContain("/api/tasks?page=1&limit=50");
      return Promise.resolve(jsonResponse(200, { tasks: [], active: "" }));
    });
    await useTasksStore.getState().setLimit(50);
    expect(useTasksStore.getState().limit).toBe(50);
  });
});
