import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTasksStore } from "../useTasksStore";

// Task 3:归档流(排队归档 / 恢复 / 删除)+ 服务端分页(/task-archives*、/tasks/archive/batch)。
// server 契约参照 server/server.go 路由注册与 server/task_archives.go。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function rawTask(id: string) {
  return {
    id,
    name: `任务${id}`,
    status: "done",
    created_unix: 1763712000,
    created_at: "2026-11-21T08:00:00Z",
    goals_total: 1,
    goals_met: 1,
    findings: { critical: 0, high: 0, medium: 0, low: 0 },
  };
}

function rawArchive(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    task_id: 100 + id,
    state: "ready",
    phase: "done",
    progress: 100,
    format_version: 1,
    original_size: 1024,
    compressed_size: 256,
    task_name: `已归档任务${id}`,
    task_description: "描述",
    task_goal: "目标",
    original_status: "done",
    source_task_ids: [],
    remaining_timeout_seconds: 0,
    data_counts: {},
    aggregate_stats: {},
    requested_at: "2026-11-21T09:00:00Z",
    created_at: "2026-11-21T09:00:00Z",
    updated_at: "2026-11-21T09:00:00Z",
    archived_at: "2026-11-21T09:05:00Z",
    ...extra,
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
    archives: [],
    archivesTotal: 0,
    archivesPage: 1,
    archivesLoading: false,
    page: 1,
    limit: 20,
    total: 0,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTasksStore.loadArchives", () => {
  it("GET /api/task-archives?page=1&size=20 → items+total 映射为 camelCase", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain("/api/task-archives?page=1&size=20");
      return Promise.resolve(jsonResponse(200, { items: [rawArchive(1)], total: 1 }));
    });
    await useTasksStore.getState().loadArchives();
    const s = useTasksStore.getState();
    expect(s.archivesTotal).toBe(1);
    expect(s.archives[0]).toMatchObject({
      id: 1,
      taskId: 101,
      state: "ready",
      taskName: "已归档任务1",
      originalSize: 1024,
      compressedSize: 256,
      archivedAt: "2026-11-21T09:05:00Z",
    });
  });

  it("带分页/搜索/状态参数 → URL 携带 page/size/q/state", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      const q = url.slice(url.indexOf("?") + 1);
      const params = new URLSearchParams(q);
      expect(url.startsWith("/api/task-archives") || url.includes("/api/task-archives?")).toBe(true);
      expect(params.get("page")).toBe("2");
      expect(params.get("size")).toBe("20");
      expect(params.get("q")).toBe("内网");
      expect(params.get("state")).toBe("ready");
      return Promise.resolve(jsonResponse(200, { items: [], total: 0 }));
    });
    await useTasksStore.getState().loadArchives({ page: 2, q: "内网", state: "ready" });
    expect(useTasksStore.getState().archives).toEqual([]);
  });
});

describe("useTasksStore.archiveTasks", () => {
  it("POST /api/tasks/archive/batch {task_ids} → 任务从可见列表移除", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/tasks/archive/batch")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ task_ids: ["2"] });
        return Promise.resolve(jsonResponse(202, { items: [{ id: "2", ok: true, queued: true }] }));
      }
      if (url.split("?")[0].endsWith("/api/tasks")) {
        return Promise.resolve(jsonResponse(200, { tasks: [rawTask("1"), rawTask("2")], active: "" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTasksStore.getState().load();
    expect(useTasksStore.getState().tasks).toHaveLength(2);
    const ok = await useTasksStore.getState().archiveTasks(["2"]);
    expect(ok).toBe(true);
    expect(useTasksStore.getState().tasks.map((t) => t.id)).toEqual(["1"]);
    expect(useTasksStore.getState().statusCounts.all).toBe(1);
  });

  it("空 ids 不发请求", async () => {
    const ok = await useTasksStore.getState().archiveTasks([]);
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useTasksStore.restoreArchives", () => {
  it("POST /api/task-archives/restore/batch {archive_ids} → 任务回列表 + 归档列表刷新", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/task-archives/restore/batch")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ archive_ids: [7] });
        return Promise.resolve(jsonResponse(202, { items: [{ id: "7", ok: true, queued: true, archive_id: 7 }] }));
      }
      if (url.includes("/api/task-archives?")) {
        return Promise.resolve(jsonResponse(200, { items: [rawArchive(7, { state: "restoring" })], total: 1 }));
      }
      if (url.split("?")[0].endsWith("/api/tasks")) {
        // 恢复排队后,worker 完成时任务重新出现在 /api/tasks
        return Promise.resolve(jsonResponse(200, { tasks: [rawTask("9")], active: "" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTasksStore.getState().loadArchives();
    const ok = await useTasksStore.getState().restoreArchives([7]);
    expect(ok).toBe(true);
    const s = useTasksStore.getState();
    expect(s.tasks.map((t) => t.id)).toEqual(["9"]); // restore 回列表
    expect(s.archives[0]?.state).toBe("restoring"); // 归档列表已刷新
  });
});

describe("useTasksStore.deleteArchives", () => {
  it("POST /api/task-archives/delete/batch {archive_ids} → 归档从列表移除", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/task-archives/delete/batch")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ archive_ids: [7] });
        return Promise.resolve(jsonResponse(202, { items: [{ id: "7", ok: true, queued: true, archive_id: 7 }] }));
      }
      if (url.includes("/api/task-archives?")) {
        return Promise.resolve(jsonResponse(200, { items: [], total: 0 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useTasksStore.setState({
      archives: [
        {
          id: 7,
          taskId: 107,
          state: "ready",
          phase: "done",
          progress: 100,
          formatVersion: 1,
          originalSize: 1,
          compressedSize: 1,
          taskName: "x",
          taskDescription: "",
          taskGoal: "",
          originalStatus: "done",
          sourceTaskIds: [],
          remainingTimeoutSeconds: 0,
          dataCounts: {},
          aggregateStats: {},
          requestedAt: "t",
          createdAt: "t",
          updatedAt: "t",
        },
      ],
      archivesTotal: 1,
    });
    const ok = await useTasksStore.getState().deleteArchives([7]);
    expect(ok).toBe(true);
    expect(useTasksStore.getState().archives).toEqual([]);
    expect(useTasksStore.getState().archivesTotal).toBe(0);
  });
});
