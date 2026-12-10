import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTasksStore } from "../useTasksStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function task(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `任务${id}`,
    status,
    created_unix: 1763712000,
    created_at: "2026-11-21T08:00:00Z",
    goals_total: 2,
    goals_met: 1,
    in_flight: 0,
    findings: { critical: 0, high: 1, medium: 0, low: 0 },
    distinct_findings: 1,
    tokens: { input_tokens: 10, output_tokens: 20 },
    paused: status === "paused",
    ...extra,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTasksStore.setState({ tasks: [], loading: false, error: null, statusFilter: "all" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTasksStore.load", () => {
  it("拉取列表并派生状态筛选/计数", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        active: "1",
        tasks: [task("1", "running"), task("2", "done"), task("3", "running"), task("4", "paused")],
      }),
    );
    await useTasksStore.getState().load();
    const s = useTasksStore.getState();
    expect(s.tasks).toHaveLength(4);
    expect(s.statusCounts).toEqual({ all: 4, running: 2, paused: 1, done: 1, failed: 0, created: 0 });

    s.setStatusFilter("running");
    expect(useTasksStore.getState().visibleTasks.map((t) => t.id)).toEqual(["1", "3"]);
    useTasksStore.getState().setStatusFilter("all");
    expect(useTasksStore.getState().visibleTasks).toHaveLength(4);
  });

  it("失败 → error 且 loading 复位", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "internal" }));
    await useTasksStore.getState().load();
    expect(useTasksStore.getState().error).toBeTruthy();
    expect(useTasksStore.getState().loading).toBe(false);
  });
});

describe("useTasksStore.createTask", () => {
  it("向导最小集提交 → POST /api/tasks → 新任务出现在列表头部", async () => {
    let created = false;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      // Task 3 起列表 GET 携带分页参数(?page=&limit=),按路径匹配
      if (url.split("?")[0] === "http://127.0.0.1:18787/api/tasks" || url.split("?")[0].endsWith("/api/tasks")) {
        if (!created) return Promise.resolve(jsonResponse(200, { tasks: [], active: "" }));
        return Promise.resolve(jsonResponse(200, { tasks: [task("9", "created")], active: "" }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTasksStore.getState().load();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tasks") && init?.method === "POST") {
        created = true;
        expect(JSON.parse(String(init.body))).toEqual({
          name: "新任务",
          description: "测试描述",
          goal: "拿到 flag",
          seed_first_intent: true,
        });
        return Promise.resolve(jsonResponse(201, task("9", "created")));
      }
      return Promise.resolve(jsonResponse(200, { tasks: [task("9", "created")], active: "" }));
    });
    const ok = await useTasksStore.getState().createTask({
      name: "新任务",
      description: "测试描述",
      goal: "拿到 flag",
      seedFirstIntent: true,
    });
    expect(ok).toBe(true);
    expect(useTasksStore.getState().tasks[0].id).toBe("9");
  });

  it("服务端 400 → error 且返回 false", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(400, { error: "目标不能为空", code: "goal_required" })),
    );
    const ok = await useTasksStore.getState().createTask({ description: "d", goal: "" });
    expect(ok).toBe(false);
    expect(useTasksStore.getState().error).toBe("目标不能为空");
  });
});

describe("useTasksStore.control", () => {
  it("pause → POST /api/tasks/1/control {action:pause} → 本地状态刷新", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/1/control")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ action: "pause" });
        return Promise.resolve(jsonResponse(200, { id: "1", paused: true, status: "paused" }));
      }
      return Promise.resolve(
        jsonResponse(200, { tasks: [task("1", "paused")], active: "" }),
      );
    });
    await useTasksStore.getState().control("1", "pause");
    expect(useTasksStore.getState().tasks[0].status).toBe("paused");
  });

  it("remove → DELETE /api/tasks/2 → 列表移除", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/2") && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(200, {}));
      }
      return Promise.resolve(jsonResponse(200, { tasks: [task("1", "running")], active: "" }));
    });
    await useTasksStore.getState().load();
    await useTasksStore.getState().remove("2");
    expect(useTasksStore.getState().tasks.map((t) => t.id)).toEqual(["1"]);
  });
});
