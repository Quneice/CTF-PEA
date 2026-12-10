import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandQuery, toolInput, truncateFirstLine, useCommandsStore } from "../useCommandsStore";

// server 契约(server/server.go + server/commands.go + db/commands.go):
// - GET /api/commands?task=&q=&page=&size= → {commands:[{id,exploration_id,worker,tool,
//   command,output,is_error,created_at}], total}(page 为 0 起)
// - GET /api/commands/stats?task=&q= → {stats:[{tool,total,errors}]}(统计跟随筛选,不分页)
// command:原始工具输入 JSON(Bash 的 {"command":..} 展示时剥壳,对照上游 toolInput)。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function commandPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    exploration_id: 3,
    worker: "worker#1",
    tool: "Bash",
    command: '{"command":"ls -la /tmp"}',
    output: "total 0",
    is_error: false,
    created_at: "2026-11-22T08:00:00Z",
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useCommandsStore.setState({
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    query: "",
    appliedQuery: "",
    taskFilter: "",
    loading: false,
    error: null,
    stats: [],
    statsLoading: false,
    statsOpen: false,
    selected: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("commandQuery(筛选参数拼装)", () => {
  it("page 转 0 起,空筛选不进 query", () => {
    expect(commandQuery(1, 50, "", "")).toBe("page=0&size=50");
    expect(commandQuery(3, 25, "7", "http")).toBe("page=2&size=25&task=7&q=http");
  });
});

describe("toolInput / truncateFirstLine(展示辅助)", () => {
  it("Bash 输入剥壳为裸命令", () => {
    expect(toolInput('{"command":"ls -la"}')).toBe("ls -la");
  });

  it("其他工具输入美化 JSON;非 JSON 原样", () => {
    expect(toolInput('{"path":"/etc"}')).toBe('{\n  "path": "/etc"\n}');
    expect(toolInput("plain")).toBe("plain");
  });

  it("truncateFirstLine 取首行并截断", () => {
    expect(truncateFirstLine("first\nsecond")).toBe("first");
    expect(truncateFirstLine("x".repeat(90)).length).toBe(81);
    expect(truncateFirstLine("x".repeat(90)).endsWith("…")).toBe(true);
  });
});

describe("useCommandsStore.load", () => {
  it("拉取列表并映射 camelCase/总数", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { commands: [commandPayload(), commandPayload({ id: 12, is_error: true })], total: 2 }),
    );
    await useCommandsStore.getState().load();
    const s = useCommandsStore.getState();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/commands?page=0&size=50");
    expect(s.items).toHaveLength(2);
    expect(s.items[0]).toMatchObject({ id: 11, explorationId: 3, worker: "worker#1", isError: false });
    expect(s.items[1].isError).toBe(true);
    expect(s.total).toBe(2);
    expect(s.loading).toBe(false);
  });

  it("筛选随请求携带:任务 + 关键字 + 翻页", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { commands: [], total: 0 }));
    await useCommandsStore.getState().search("http");
    await useCommandsStore.getState().setTaskFilter("7");
    await useCommandsStore.getState().setPage(2);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toBe("/api/commands?page=0&size=50&q=http");
    expect(urls[1]).toBe("/api/commands?page=0&size=50&task=7&q=http");
    expect(urls[2]).toBe("/api/commands?page=1&size=50&task=7&q=http");
  });

  it("切换页大小重置页码", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { commands: [], total: 0 }));
    await useCommandsStore.getState().setPageSize(25);
    const s = useCommandsStore.getState();
    expect(s.pageSize).toBe(25);
    expect(s.page).toBe(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("size=25");
  });

  it("失败 → error 且 loading 复位", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    await useCommandsStore.getState().load();
    expect(useCommandsStore.getState().error).toBe("boom");
    expect(useCommandsStore.getState().loading).toBe(false);
  });

  it("慢的旧响应被丢弃(过期响应守卫:先翻页再回旧包)", async () => {
    let resolveSlow!: (v: Response) => void;
    const slow = new Promise<Response>((resolve) => (resolveSlow = resolve));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("page=0")) return slow; // 旧页响应挂起
      return jsonResponse(200, { commands: [commandPayload({ id: 99 })], total: 1 });
    });
    const first = useCommandsStore.getState().load(); // page=0 慢
    await useCommandsStore.getState().setPage(2); // page=1 快,先落地
    resolveSlow(jsonResponse(200, { commands: [commandPayload({ id: 1 })], total: 88 }));
    await first;
    const s = useCommandsStore.getState();
    expect(s.items.map((c) => c.id)).toEqual([99]); // 旧包(page=0)被丢弃,未覆盖新页
    expect(s.total).toBe(1);
    expect(s.loading).toBe(false);
  });
});

describe("useCommandsStore.loadStats", () => {
  it("统计跟随筛选(task/q),不分页", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/commands/stats")) {
        return jsonResponse(200, { stats: [{ tool: "Bash", total: 12, errors: 2 }] });
      }
      return jsonResponse(200, { commands: [], total: 0 });
    });
    const s = useCommandsStore.getState();
    s.setQuery("http");
    await s.search("http");
    await s.setTaskFilter("7");
    await useCommandsStore.getState().loadStats();
    expect(useCommandsStore.getState().stats).toEqual([{ tool: "Bash", total: 12, errors: 2 }]);
    const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(String(last?.[0])).toBe("/api/commands/stats?task=7&q=http");
  });

  it("统计失败 → error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "stats boom" }));
    await useCommandsStore.getState().loadStats();
    expect(useCommandsStore.getState().error).toBe("stats boom");
    expect(useCommandsStore.getState().statsLoading).toBe(false);
  });
});
