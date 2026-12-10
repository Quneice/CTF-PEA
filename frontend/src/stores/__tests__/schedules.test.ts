import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterSchedules, scheduleBody, useSchedulesStore, type ScheduleDraft } from "../useSchedulesStore";
import type { Schedule } from "../../lib/types";

// server 契约(server/server.go + server/schedules.go + db/schedules.go):
// - GET /api/schedules → {schedules:[TaskSchedule DTO]}(snake_case;附 next_start/next_end/
//   run_count/last_run_at/timezone)
// - GET /api/schedules/{id} → DTO + history:[{id,task_id?,action,success,message,created_at}]
// - POST /api/schedules、PATCH /api/schedules/{id} → scheduleRequest
//   {name,enabled,timezone_mode,schedule_type,run_date,end_date,weekdays,start_time,end_time,
//    start_immediately,task_ids}
// - DELETE /api/schedules/{id};POST /api/schedules/{id}/pause|resume|run-now
// - GET /api/tasks → {tasks:[...]}(绑定任务选择器)
// 规则域:once(指定日期)/weekly(按周)时间窗,无 cron 字段 —— 表单以 server 结构体为准。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function schedulePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "周末持续扫描",
    remark: "备注",
    enabled: true,
    timezone_mode: "beijing",
    schedule_type: "weekly",
    weekdays: [6, 7],
    start_time: "18:00",
    end_time: "",
    start_immediately: false,
    status: "waiting",
    created_at: "2026-11-21T08:00:00Z",
    updated_at: "2026-11-21T08:00:00Z",
    task_ids: [7, 8],
    timezone: "Asia/Shanghai",
    server_time: "2026-11-22T08:00:00Z",
    run_count: 4,
    last_run_at: "2026-11-22T18:00:00Z",
    next_start: "2026-11-23T18:00:00+08:00",
    next_end: "2026-11-23T22:00:00+08:00",
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

function resetStore() {
  useSchedulesStore.setState({
    items: [],
    tasks: [],
    loading: false,
    error: null,
    query: "",
    page: 1,
    pageSize: 10,
    visibleItems: [],
    filteredTotal: 0,
    editingId: null,
    editing: null,
    saving: false,
    selectedIds: [],
    expandedId: null,
    timelineById: {},
    timelineLoadingId: null,
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("scheduleBody(表单 → server scheduleRequest)", () => {
  const draft: ScheduleDraft = {
    name: "周末持续扫描",
    enabled: false,
    timezoneMode: "system",
    scheduleType: "weekly",
    runDate: "",
    endDate: "",
    weekdays: [6, 7],
    startTime: "18:00",
    endTime: "22:00",
    startImmediately: true,
    taskIds: [7, 8],
  };

  it("全量字段 snake_case 映射", () => {
    expect(scheduleBody(draft)).toEqual({
      name: "周末持续扫描",
      enabled: false,
      timezone_mode: "system",
      schedule_type: "weekly",
      run_date: "",
      end_date: "",
      weekdays: [6, 7],
      start_time: "18:00",
      end_time: "22:00",
      start_immediately: true,
      task_ids: [7, 8],
    });
  });

  it("一次性计划带起止日期", () => {
    expect(
      scheduleBody({ ...draft, scheduleType: "once", runDate: "2026-11-23", endDate: "2026-11-24", weekdays: [] }),
    ).toMatchObject({ schedule_type: "once", run_date: "2026-11-23", end_date: "2026-11-24", weekdays: [] });
  });
});

/** camelCase 的 Schedule 夹具(store 映射后的形状;供检索/选择/时间线等用例)。 */
function schedFixture(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 1,
    name: "周末持续扫描",
    enabled: true,
    timezoneMode: "beijing",
    scheduleType: "weekly",
    weekdays: [6, 7],
    startTime: "18:00",
    endTime: "",
    startImmediately: false,
    status: "waiting",
    taskIds: [7],
    ...overrides,
  };
}

describe("filterSchedules(客户端检索)", () => {
  const weekly = schedFixture();
  const once = schedFixture({ id: 2, name: "一次性收尾", scheduleType: "once", runDate: "2026-11-23", taskIds: [9] });

  it("命中名称/周期描述/任务 ID", () => {
    expect(filterSchedules([weekly, once], "周末").map((s) => s.id)).toEqual([1]);
    expect(filterSchedules([weekly, once], "每周").map((s) => s.id)).toEqual([1]);
    expect(filterSchedules([weekly, once], "一次性").map((s) => s.id)).toEqual([2]);
    expect(filterSchedules([weekly, once], "#7").map((s) => s.id)).toEqual([1]);
    expect(filterSchedules([weekly, once], "2026年11月23日").map((s) => s.id)).toEqual([2]);
    expect(filterSchedules([weekly, once], "  ")).toHaveLength(2);
  });
});

describe("useSchedulesStore.load", () => {
  it("拉计划列表 + 任务选择器并派生可见页", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tasks")) {
        return jsonResponse(200, {
          tasks: [
            { id: "7", name: "任务七", description: "desc", goal: "g", status: "running" },
            { id: "8", name: "", description: "未命名", goal: "", status: "done" },
          ],
          active: "7",
        });
      }
      return jsonResponse(200, { schedules: [schedulePayload()] });
    });
    await useSchedulesStore.getState().load();
    const s = useSchedulesStore.getState();
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({
      id: 1,
      name: "周末持续扫描",
      timezoneMode: "beijing",
      scheduleType: "weekly",
      weekdays: [6, 7],
      startTime: "18:00",
      endTime: "",
      startImmediately: false,
      status: "waiting",
      runCount: 4,
      taskIds: [7, 8],
      nextStart: "2026-11-23T18:00:00+08:00",
    });
    expect(s.tasks).toEqual([
      { id: 7, name: "任务七", description: "desc", status: "running" },
      { id: 8, name: "未命名", description: "未命名", status: "done" },
    ]);
    expect(s.visibleItems).toHaveLength(1);
    expect(s.filteredTotal).toBe(1);
    expect(s.loading).toBe(false);
  });

  it("失败 → error", async () => {
    // mockImplementation 保证每次调用拿到全新 Response(共享实例二次读 body 会抛 TypeError)
    fetchMock.mockImplementation(async () => jsonResponse(500, { error: "boom" }));
    await useSchedulesStore.getState().load();
    expect(useSchedulesStore.getState().error).toBe("boom");
    expect(useSchedulesStore.getState().loading).toBe(false);
  });
});

describe("save(创建/编辑)", () => {
  it("创建 → POST /api/schedules(完整 body)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, schedulePayload()));
    useSchedulesStore.setState({
      editing: {
        name: "周末持续扫描",
        enabled: true,
        timezoneMode: "beijing",
        scheduleType: "weekly",
        runDate: "",
        endDate: "",
        weekdays: [6],
        startTime: "18:00",
        endTime: "",
        startImmediately: false,
        taskIds: [7],
      },
      editingId: null,
    });
    const draft = useSchedulesStore.getState().editing!;
    const ok = await useSchedulesStore.getState().save(draft);
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/schedules");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({
        name: "周末持续扫描",
        enabled: true,
        timezone_mode: "beijing",
        schedule_type: "weekly",
        run_date: "",
        end_date: "",
        weekdays: [6],
        start_time: "18:00",
        end_time: "",
        start_immediately: false,
        task_ids: [7],
      }),
    );
    expect(useSchedulesStore.getState().editing).toBeNull();
    expect(useSchedulesStore.getState().editingId).toBeNull();
  });

  it("编辑 → PATCH /api/schedules/{id}", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, schedulePayload()));
    useSchedulesStore.setState({
      editingId: 1,
      editing: {
        name: "改名",
        enabled: true,
        timezoneMode: "beijing",
        scheduleType: "weekly",
        runDate: "",
        endDate: "",
        weekdays: [1],
        startTime: "09:00",
        endTime: "",
        startImmediately: false,
        taskIds: [],
      },
    });
    const ok = await useSchedulesStore.getState().save(useSchedulesStore.getState().editing!);
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/schedules/1");
    expect(init?.method).toBe("PATCH");
  });

  it("校验失败不发请求", async () => {
    useSchedulesStore.setState({
      editing: {
        name: "  ",
        enabled: true,
        timezoneMode: "beijing",
        scheduleType: "weekly",
        runDate: "",
        endDate: "",
        weekdays: [],
        startTime: "",
        endTime: "",
        startImmediately: false,
        taskIds: [],
      },
    });
    const ok = await useSchedulesStore.getState().save(useSchedulesStore.getState().editing!);
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useSchedulesStore.getState().error).toBeTruthy();
  });
});

describe("remove / runNow / pause / resume", () => {
  /** 列表/任务 GET 全部回成功载荷(每次全新 Response)。 */
  function mockHappyList() {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "DELETE") return jsonResponse(200, { ok: true });
      if (method === "POST") return jsonResponse(200, { ok: true, started: 1, errors: [] });
      if (url.endsWith("/api/tasks")) return jsonResponse(200, { tasks: [] });
      return jsonResponse(200, { schedules: [] });
    });
  }

  it("remove → DELETE /api/schedules/{id} 并清理时间线/选择", async () => {
    mockHappyList();
    useSchedulesStore.setState({ items: [], expandedId: 1, timelineById: { 1: schedFixture() }, selectedIds: [1] });
    const ok = await useSchedulesStore.getState().remove(1);
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/schedules/1");
    expect(init?.method).toBe("DELETE");
    const s = useSchedulesStore.getState();
    expect(s.expandedId).toBeNull();
    expect(s.timelineById[1]).toBeUndefined();
    expect(s.selectedIds).toEqual([]);
  });

  it("runNow → POST run-now,部分失败记 error", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "POST") {
        return jsonResponse(200, { ok: true, started: 1, errors: ["任务 #8 已结束，无法立即运行"] });
      }
      if (String(input).endsWith("/api/tasks")) return jsonResponse(200, { tasks: [] });
      return jsonResponse(200, { schedules: [] });
    });
    const ok = await useSchedulesStore.getState().runNow(1);
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/schedules/1/run-now");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(useSchedulesStore.getState().error).toBe("任务 #8 已结束，无法立即运行");
  });

  it("pause/resume → POST pause|resume", async () => {
    mockHappyList();
    await useSchedulesStore.getState().pause(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/schedules/1/pause");
    fetchMock.mockClear();
    mockHappyList();
    await useSchedulesStore.getState().resume(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/schedules/1/resume");
  });
});

describe("toggleTimeline(时间线懒加载)", () => {
  it("展开时 GET /{id} 缓存 history", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        ...schedulePayload(),
        history: [{ id: 9, task_id: 7, action: "resume", success: true, message: "立即运行", created_at: "2026-11-22T18:00:00Z" }],
      }),
    );
    useSchedulesStore.setState({ items: [schedFixture()] });
    await useSchedulesStore.getState().toggleTimeline(1);
    let s = useSchedulesStore.getState();
    expect(s.expandedId).toBe(1);
    expect(s.timelineById[1]?.history?.[0]).toMatchObject({ id: 9, taskId: 7, action: "resume" });
    // 再点收起,不重复请求
    await useSchedulesStore.getState().toggleTimeline(1);
    s = useSchedulesStore.getState();
    expect(s.expandedId).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("选择/批量", () => {
  it("toggleSelect 全选本页/清空", () => {
    useSchedulesStore.setState({ items: [schedFixture(), schedFixture({ id: 2, name: "第二计划" })], visibleItems: [] });
    const s = useSchedulesStore.getState();
    s.toggleSelect(1, true);
    expect(useSchedulesStore.getState().selectedIds).toEqual([1]);
    useSchedulesStore.getState().toggleSelect(1, false);
    expect(useSchedulesStore.getState().selectedIds).toEqual([]);
  });

  it("bulkRemove 逐个 DELETE 并清选择", async () => {
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "DELETE") return jsonResponse(200, { ok: true });
      if (String(_input).endsWith("/api/tasks")) return jsonResponse(200, { tasks: [] });
      return jsonResponse(200, { schedules: [] });
    });
    useSchedulesStore.setState({ selectedIds: [1, 2] });
    await useSchedulesStore.getState().bulkRemove();
    const deletes = fetchMock.mock.calls
      .map((c) => `${c[1]?.method} ${c[0]}`)
      .filter((m) => m.startsWith("DELETE"));
    expect(deletes).toEqual(["DELETE /api/schedules/1", "DELETE /api/schedules/2"]);
    expect(useSchedulesStore.getState().selectedIds).toEqual([]);
  });

  it("bulkRun 汇总 started/errors", async () => {
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "POST") return jsonResponse(200, { ok: true, started: 2, errors: [] });
      if (String(_input).endsWith("/api/tasks")) return jsonResponse(200, { tasks: [] });
      return jsonResponse(200, { schedules: [] });
    });
    useSchedulesStore.setState({ selectedIds: [1] });
    await useSchedulesStore.getState().bulkRun();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/schedules/1/run-now");
    expect(useSchedulesStore.getState().error).toBeNull();
  });
});

describe("setQuery / setPage(本地检索分页)", () => {
  function manySchedules(n: number) {
    return Array.from({ length: n }, (_, i) => schedFixture({ id: i + 1, name: `计划 ${i + 1}` }));
  }

  it("检索重置页码,翻页切窗口", () => {
    useSchedulesStore.setState({ items: manySchedules(25), visibleItems: manySchedules(25), filteredTotal: 25, page: 3 });
    const s = useSchedulesStore.getState();
    s.setPage(2);
    expect(useSchedulesStore.getState().visibleItems.map((x) => x.id)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    useSchedulesStore.getState().setQuery("计划");
    const s2 = useSchedulesStore.getState();
    expect(s2.page).toBe(1);
    expect(s2.filteredTotal).toBe(25);
    expect(s2.visibleItems).toHaveLength(10);
  });

  it("setPageSize 切每页条数并回到第一页", () => {
    useSchedulesStore.setState({ items: manySchedules(25), visibleItems: manySchedules(25), filteredTotal: 25, page: 2 });
    useSchedulesStore.getState().setPageSize(50);
    const s = useSchedulesStore.getState();
    expect(s.pageSize).toBe(50);
    expect(s.page).toBe(1);
    expect(s.visibleItems).toHaveLength(25);
  });
});
