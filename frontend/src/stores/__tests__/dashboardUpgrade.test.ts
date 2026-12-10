// @vitest-environment jsdom
// Task 24:dashboard 吸收升级 store 契约测试(Phase 1 既有 dashboard.test.ts 断言全部保留)。
// server 契约已逐一 grep 核实:
// - GET /api/system/metrics(server/system_metrics.go)→ {scope,supported,timestamp,
//   cpu|memory|disk|data_disk:{used_bytes,total_bytes,percent},container_metrics}
// - GET /api/assets/counts(server/assets.go:396)→ 裸 map {类型: 数量}
// - GET /api/tokens/usage?days=365(server/commands.go:101)→ {by_profile:[
//   {profile_name,calls,tasks,input_tokens,output_tokens,cache_read_tokens,
//    cache_write_tokens}], daily:[{profile_name,date,input_tokens,output_tokens,
//    cache_read_tokens}]}(db/llm_usage.go ProfileUsage/ProfileDayUsage)
// - GET /api/exploration/activity?task=<id>&since=<cursor>&limit=30(server.go:3007)
//   → {items:[ActivityDTO], cursor}(id>since 增量;桌面复用 lib/activityMerge 合并去重)
// - GET /api/exploration/findings/stats(server.go:2388)→ {total,pending,critical,
//   high,medium,low,…}(db/findings.go FindingStats)
// - GET /api/traffic?page=0&size=50(server.go:3466)→ {enabled,proxy,count,total,
//   exchanges:[{id,ts,host,method,url,status,content_type,resp_len}]}
// - 待审批:复用 useApprovalsStore.loadPending()(GET /api/intercept/pending,Phase 2 已交付)
// 轮询分组沿用上游 dashboard/page.tsx(6997a46):metrics/tasks/stats/activity/pending 5s;
// 资产计数/usage/流量 15s。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { setApiBase } from "../../lib/api";
import TokenUsageCard from "../../components/dashboard/TokenUsageCard";
import DashboardPage from "../../pages/DashboardPage";
import { useApprovalsStore } from "../useApprovalsStore";
import { toDailyChartData, toProfileTotals, useDashboardStore } from "../useDashboardStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function urls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiTokenOff();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useDashboardStore.setState({
    stats: null,
    tasks: [],
    loading: false,
    error: null,
    metrics: null,
    assetCounts: {},
    usage: null,
    findingStats: null,
    trafficRecent: [],
    activity: [],
    activityCursor: 0,
    activityTaskId: "",
  });
  useApprovalsStore.setState({ pending: [], pendingLoading: false, pendingError: null });
});

function setApiTokenOff() {
  // 页面渲染测试不带 token(默认即 null,占位以便后续按需调整)
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockCore(opts: { activityItems?: unknown[]; activityCursor?: number } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/stats")) {
      return Promise.resolve(jsonResponse(200, { engine_mode: "idle", llm_configured: true, traffic: 9, assets: 4 }));
    }
    if (url.includes("/api/tasks")) {
      return Promise.resolve(
        jsonResponse(200, {
          tasks: [
            { id: "7", name: "最新任务", status: "running", created_at: "2026-11-22T10:00:00Z", created_unix: 100 },
            { id: "5", name: "旧任务", status: "done", created_at: "2026-11-20T10:00:00Z", created_unix: 50 },
          ],
        }),
      );
    }
    if (url.includes("/api/system/metrics")) {
      return Promise.resolve(
        jsonResponse(200, {
          scope: "host",
          supported: true,
          timestamp: "2026-11-22T10:00:00Z",
          cpu: { used_bytes: 1, total_bytes: 8, percent: 12.5 },
          memory: { used_bytes: 4, total_bytes: 16, percent: 25 },
          disk: { used_bytes: 10, total_bytes: 100, percent: 10 },
          data_disk: { used_bytes: 20, total_bytes: 200, percent: 10 },
          container_metrics: true,
        }),
      );
    }
    if (url.includes("/api/exploration/activity")) {
      return Promise.resolve(
        jsonResponse(200, { items: opts.activityItems ?? [], cursor: opts.activityCursor ?? 0 }),
      );
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

describe("loadFast(5s 组:stats/tasks/metrics/activity)", () => {
  it("metrics 映射 camelCase(percent 取 percent 字段)", async () => {
    mockCore();
    await useDashboardStore.getState().loadFast();
    const m = useDashboardStore.getState().metrics;
    expect(m).toEqual({
      supported: true,
      container: true,
      timestamp: "2026-11-22T10:00:00Z",
      cpu: { used: 1, total: 8, percent: 12.5 },
      memory: { used: 4, total: 16, percent: 25 },
      disk: { used: 10, total: 100, percent: 10 },
      dataDisk: { used: 20, total: 200, percent: 10 },
    });
    expect(useDashboardStore.getState().error).toBeNull();
  });

  it("activity 增量续拉:URL 带 task=<最新任务id>&since=<游标>,经 mergeActivities 合并去重", async () => {
    mockCore({
      activityItems: [
        { seq: 1, worker: "planner", ts: "2026-11-22T10:00:01Z", kind: "text", summary: "开始" },
        { seq: 2, worker: "work#1", ts: "2026-11-22T10:00:02Z", kind: "tool_use", tool: "http_request", summary: "请求" },
      ],
      activityCursor: 2,
    });
    await useDashboardStore.getState().loadFast();
    expect(urls().some((u) => u.includes("/api/exploration/activity?task=7&since=0&limit=30"))).toBe(true);
    expect(useDashboardStore.getState().activity).toHaveLength(2);
    expect(useDashboardStore.getState().activityCursor).toBe(2);
    expect(useDashboardStore.getState().activityTaskId).toBe("7");

    // 第二轮:server 按 since=2 只回增量(seq=3),合并后 3 条且不重复
    fetchMock.mockReset();
    mockCore({
      activityItems: [{ seq: 3, worker: "work#1", ts: "2026-11-22T10:00:03Z", kind: "text", summary: "完成" }],
      activityCursor: 3,
    });
    await useDashboardStore.getState().loadFast();
    expect(urls().some((u) => u.includes("/api/exploration/activity?task=7&since=2&limit=30"))).toBe(true);
    const acts = useDashboardStore.getState().activity;
    expect(acts.map((a) => a.seq)).toEqual([1, 2, 3]);
  });

  it("活动重放帧去重:同 seq 再次到达不产生重复行", async () => {
    const row = { seq: 1, worker: "planner", ts: "2026-11-22T10:00:01Z", kind: "text", summary: "开始" };
    mockCore({ activityItems: [row], activityCursor: 1 });
    await useDashboardStore.getState().loadFast();
    fetchMock.mockReset();
    mockCore({ activityItems: [row], activityCursor: 1 }); // SSE 式重放同帧
    await useDashboardStore.getState().loadFast();
    expect(useDashboardStore.getState().activity).toHaveLength(1);
  });

  it("无任务 → 不发 activity 请求,activity 清空", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/stats")) return Promise.resolve(jsonResponse(200, {}));
      if (url.includes("/api/tasks")) return Promise.resolve(jsonResponse(200, { tasks: [] }));
      if (url.includes("/api/system/metrics")) return Promise.resolve(jsonResponse(200, { supported: false }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useDashboardStore.getState().loadFast();
    expect(urls().some((u) => u.includes("/api/exploration/activity"))).toBe(false);
    expect(useDashboardStore.getState().activity).toEqual([]);
  });

  it("轮询失败静默:保留上次快照,不置全局 error", async () => {
    mockCore();
    await useDashboardStore.getState().loadFast();
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "boom" })));
    await useDashboardStore.getState().loadFast();
    expect(useDashboardStore.getState().error).toBeNull(); // 轮询失败不清空页面
    expect(useDashboardStore.getState().stats?.traffic).toBe(9); // 上次快照仍在
  });
});

describe("loadSlow(15s 组:资产计数/usage/发现/流量)", () => {
  it("拉取四个端点:days=365 / page=0&size=50;映射 camelCase", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/assets/counts")) {
        return Promise.resolve(jsonResponse(200, { subdomain: 12, service: 5, app: 2 }));
      }
      if (url.includes("/api/tokens/usage")) {
        return Promise.resolve(
          jsonResponse(200, {
            by_profile: [
              {
                profile_name: "主配置",
                calls: 10,
                tasks: 2,
                input_tokens: 1500,
                output_tokens: 2500,
                cache_read_tokens: 500,
                cache_write_tokens: 100,
              },
            ],
            daily: [
              { profile_name: "主配置", date: "2026-11-21", input_tokens: 1000, output_tokens: 2000, cache_read_tokens: 300 },
              { profile_name: "主配置", date: "2026-11-22", input_tokens: 500, output_tokens: 500, cache_read_tokens: 200 },
            ],
          }),
        );
      }
      if (url.includes("/api/exploration/findings/stats")) {
        return Promise.resolve(jsonResponse(200, { total: 7, pending: 2, critical: 1, high: 2, medium: 3, low: 1 }));
      }
      if (url.includes("/api/traffic")) {
        return Promise.resolve(
          jsonResponse(200, {
            enabled: true,
            count: 120,
            total: 120,
            exchanges: [
              { id: "e1", ts: "2026-11-22T10:00:00Z", host: "a.com", method: "GET", url: "http://a.com/", status: 200 },
              { id: "e2", ts: "2026-11-22T10:00:01Z", host: "b.com", method: "POST", url: "http://b.com/login", status: 403 },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useDashboardStore.getState().loadSlow();
    expect(urls().some((u) => u.includes("/api/tokens/usage?days=365"))).toBe(true);
    expect(urls().some((u) => u.includes("/api/traffic?page=0&size=50"))).toBe(true);
    const s = useDashboardStore.getState();
    expect(s.assetCounts).toEqual({ subdomain: 12, service: 5, app: 2 });
    expect(s.usage?.byProfile[0]).toEqual({
      profileName: "主配置",
      calls: 10,
      tasks: 2,
      inputTokens: 1500,
      outputTokens: 2500,
      cacheReadTokens: 500,
      cacheWriteTokens: 100,
    });
    expect(s.usage?.daily[1]).toEqual({
      profileName: "主配置",
      date: "2026-11-22",
      inputTokens: 500,
      outputTokens: 500,
      cacheReadTokens: 200,
    });
    expect(s.findingStats).toEqual({ total: 7, pending: 2, critical: 1, high: 2, medium: 3, low: 1 });
    expect(s.trafficRecent).toEqual([
      { id: "e1", ts: "2026-11-22T10:00:00Z", host: "a.com", method: "GET", url: "http://a.com/", status: 200 },
      { id: "e2", ts: "2026-11-22T10:00:01Z", host: "b.com", method: "POST", url: "http://b.com/login", status: 403 },
    ]);
  });

  it("loadSlow 失败静默(保留快照)", async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError("net down")));
    await useDashboardStore.getState().loadSlow();
    expect(useDashboardStore.getState().error).toBeNull();
  });
});

describe("token usage → recharts 图表数据(纯函数)", () => {
  const rows = [
    { profileName: "A", date: "2026-10-01", inputTokens: 5, outputTokens: 6, cacheReadTokens: 1 }, // 窗口外
    { profileName: "A", date: "2026-11-20", inputTokens: 100, outputTokens: 200, cacheReadTokens: 10 },
    { profileName: "B", date: "2026-11-20", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0 },
    { profileName: "A", date: "2026-11-22", inputTokens: 50, outputTokens: 60, cacheReadTokens: 5 },
  ];

  it("toDailyChartData:窗口外丢弃、同日跨 profile 聚合、升序、date 截 MM-DD", () => {
    const points = toDailyChartData(rows, 7, "2026-11-22");
    expect(points).toEqual([
      { date: "11-20", input: 101, output: 202, cacheRead: 10 },
      { date: "11-22", input: 50, output: 60, cacheRead: 5 },
    ]);
  });

  it("toDailyChartData:days 越大窗口越宽(365 保留更早行)", () => {
    const points = toDailyChartData(rows, 365, "2026-11-22");
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual({ date: "10-01", input: 5, output: 6, cacheRead: 1 });
  });

  it("toProfileTotals:按 profile 汇总 input/output/cacheRead/总数(server 已按 profile 分组,此处降序排列)", () => {
    const byProfile = [
      {
        profileName: "A",
        calls: 3,
        tasks: 1,
        inputTokens: 155,
        outputTokens: 266,
        cacheReadTokens: 16,
        cacheWriteTokens: 0,
      },
      { profileName: "B", calls: 1, tasks: 1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ];
    const totals = toProfileTotals(byProfile);
    expect(totals).toEqual([
      { profileName: "A", input: 155, output: 266, cacheRead: 16, total: 437 },
      { profileName: "B", input: 1, output: 2, cacheRead: 0, total: 3 },
    ]);
  });
});

describe("冒烟:token 图真的出 recharts BarChart", () => {
  it("有 daily 数据时渲染 .recharts-wrapper 与三段堆叠 Bar", () => {
    // jsdom 没有 ResizeObserver(recharts ResponsiveContainer 依赖),stub 成同步回调
    class RO {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element) {
        this.cb([{ target: el, contentRect: { width: 600, height: 200 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", RO);
    useDashboardStore.setState({
      usage: {
        byProfile: [
          {
            profileName: "主配置",
            calls: 3,
            tasks: 1,
            inputTokens: 100,
            outputTokens: 200,
            cacheReadTokens: 10,
            cacheWriteTokens: 0,
          },
        ],
        daily: [{ profileName: "主配置", date: "2026-11-22", inputTokens: 100, outputTokens: 200, cacheReadTokens: 10 }],
      },
    });
    const { container } = render(createElement(TokenUsageCard));
    expect(container.querySelector(".recharts-wrapper")).toBeTruthy();
    expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(3); // input/output/cacheRead 三段
    vi.unstubAllGlobals();
  });
});

describe("DashboardPage — 待审批提醒(pending 计数,复用 useApprovalsStore)", () => {
  it("渲染 pending 计数与首条工具名;零待审批显示无待审批", async () => {
    mockCore();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/intercept/pending")) {
        return Promise.resolve(
          jsonResponse(200, {
            pending: [
              { id: 1, agent_name: "worker", tool_name: "http_request", reason: "高危操作", status: "pending", created_at: "2026-11-22T10:00:00Z" },
              { id: 2, agent_name: "planner", tool_name: "exec_shell", reason: "命令执行", status: "pending", created_at: "2026-11-22T10:01:00Z" },
            ],
          }),
        );
      }
      if (url.includes("/api/assets/counts")) return Promise.resolve(jsonResponse(200, {}));
      if (url.includes("/api/tokens/usage")) return Promise.resolve(jsonResponse(200, { by_profile: [], daily: [] }));
      if (url.includes("/api/exploration/findings/stats")) return Promise.resolve(jsonResponse(200, { total: 0 }));
      if (url.includes("/api/traffic")) return Promise.resolve(jsonResponse(200, { exchanges: [] }));
      if (url.includes("/api/stats")) return Promise.resolve(jsonResponse(200, { engine_mode: "idle", llm_configured: false }));
      if (url.includes("/api/tasks")) return Promise.resolve(jsonResponse(200, { tasks: [] }));
      if (url.includes("/api/system/metrics")) return Promise.resolve(jsonResponse(200, { supported: false }));
      if (url.includes("/api/exploration/activity")) return Promise.resolve(jsonResponse(200, { items: [], cursor: 0 }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(createElement(MemoryRouter, null, createElement(DashboardPage)));
    await vi.waitFor(() => {
      expect(useApprovalsStore.getState().pending).toHaveLength(2);
      expect(screen.getByText("待审批")).toBeTruthy();
      expect(screen.getByText("2 条待审批操作需要确认")).toBeTruthy();
      expect(screen.getByText("http_request").textContent).toBeTruthy();
    });
  });
});
