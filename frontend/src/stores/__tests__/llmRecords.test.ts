import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { llmRecordsQuery, useLlmRecordsStore } from "../useLlmRecordsStore";
import type { LlmRecord } from "../../lib/types";

// server 契约(server/server.go + server/commands.go + db/commands.go):
// - GET /api/llm/records?model=&session=&task=&page=&size= → {records, total}
// - GET /api/llm/records/{id} → 单条详情(含 request_body/response_body/raw_request/raw_response)
// - GET /api/llm/records/tasks → {tasks:[{task_id,count}]}(任务选择器)
// - GET /api/llm/records/by-model?task= → {models:[{model,calls,input_tokens,...}]}
// - DELETE /api/llm/records?task= → {deleted}(按任务整删)
// - GET/PUT /api/settings(llm_record 键;PUT 部分更新,返回完整 settings)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function recordPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: 5,
    ts: "2026-11-22T08:00:00Z",
    model: "gpt-test",
    profile_name: "主档",
    session_id: "s-abc",
    task_id: "7",
    worker: "planner",
    latency_ms: 1200,
    input_tokens: 3200,
    output_tokens: 640,
    cache_read: 100,
    cache_write: 20,
    status: "ok",
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

function resetStore() {
  useLlmRecordsStore.setState({
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    session: "",
    sessionQuery: "",
    model: "",
    pickedTask: "",
    tasks: [],
    loading: false,
    error: null,
    recordEnabled: false,
    recordBusy: false,
    selected: null,
    detail: null,
    detailLoading: false,
    rawView: false,
    models: [],
    modelsTask: "",
    modelsLoading: false,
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

describe("llmRecordsQuery(筛选参数拼装)", () => {
  it("page 转 0 起,空筛选不进 query", () => {
    expect(llmRecordsQuery({ page: 1, pageSize: 50, session: "", model: "", task: "" })).toBe(
      "page=0&size=50",
    );
    expect(llmRecordsQuery({ page: 2, pageSize: 25, session: "s-ab", model: "gpt", task: "7" })).toBe(
      "page=1&size=25&session=s-ab&model=gpt&task=7",
    );
  });
});

describe("useLlmRecordsStore.load", () => {
  it("拉取列表并映射 camelCase", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { records: [recordPayload()], total: 1 }));
    await useLlmRecordsStore.getState().load();
    const s = useLlmRecordsStore.getState();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/llm/records?page=0&size=50");
    expect(s.items[0]).toMatchObject({
      id: 5,
      profileName: "主档",
      sessionId: "s-abc",
      taskId: "7",
      latencyMs: 1200,
      inputTokens: 3200,
      cacheRead: 100,
    });
    expect(s.total).toBe(1);
  });

  it("筛选/翻页随请求携带", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/llm/records/by-model")) return jsonResponse(200, { models: [] });
      return jsonResponse(200, { records: [], total: 0 });
    });
    const s = useLlmRecordsStore.getState();
    await s.search("s-ab");
    await s.setModel("gpt");
    await s.setPickedTask("7");
    await s.setPage(2);
    const listUrls = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => /\/api\/llm\/records\?/.test(u));
    expect(listUrls[0]).toBe("/api/llm/records?page=0&size=50&session=s-ab");
    expect(listUrls[1]).toBe("/api/llm/records?page=0&size=50&session=s-ab&model=gpt");
    expect(listUrls[2]).toBe("/api/llm/records?page=0&size=50&session=s-ab&model=gpt&task=7");
    expect(listUrls[3]).toBe("/api/llm/records?page=1&size=50&session=s-ab&model=gpt&task=7");
  });

  it("loadTasks 拉任务选择器数据", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { tasks: [{ task_id: "7", count: 3 }] }));
    await useLlmRecordsStore.getState().loadTasks();
    expect(useLlmRecordsStore.getState().tasks).toEqual([{ taskId: "7", count: 3 }]);
  });

  it("失败 → error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    await useLlmRecordsStore.getState().load();
    expect(useLlmRecordsStore.getState().error).toBe("boom");
  });

  it("慢的旧列表响应被丢弃(过期响应守卫:先翻页再回旧包)", async () => {
    let resolveSlow!: (v: Response) => void;
    const slow = new Promise<Response>((resolve) => (resolveSlow = resolve));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/llm/records/by-model")) return jsonResponse(200, { models: [] });
      if (url.includes("page=0")) return slow; // 旧页响应挂起
      return jsonResponse(200, { records: [recordPayload({ id: 99 })], total: 1 });
    });
    const first = useLlmRecordsStore.getState().load(); // page=0 慢
    await useLlmRecordsStore.getState().setPage(2); // page=1 快,先落地
    resolveSlow(jsonResponse(200, { records: [recordPayload({ id: 1 })], total: 88 }));
    await first;
    const s = useLlmRecordsStore.getState();
    expect(s.items.map((r) => r.id)).toEqual([99]); // 旧包(page=0)被丢弃
    expect(s.total).toBe(1);
    expect(s.loading).toBe(false);
  });
});

describe("select + 详情懒加载", () => {
  it("选中行后 GET /{id} 拉详情,并按记录任务刷新 token 台账", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/api\/llm\/records\/\d+$/.test(url)) {
        return jsonResponse(200, {
          ...recordPayload(),
          request_body: '{"model":"gpt-test"}',
          response_body: '{"choices":[]}',
          raw_request: '{"full":true}',
          raw_response: "event: delta",
        });
      }
      if (url.includes("/api/llm/records/by-model")) {
        return jsonResponse(200, { models: [{ model: "gpt-test", calls: 2, input_tokens: 5, output_tokens: 3, cache_read_tokens: 0, cache_write_tokens: 0 }] });
      }
      return jsonResponse(200, { records: [recordPayload()], total: 1 });
    });
    const store = useLlmRecordsStore.getState();
    await store.load();
    await useLlmRecordsStore.getState().select(useLlmRecordsStore.getState().items[0]);
    const s = useLlmRecordsStore.getState();
    const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(String(last?.[0])).toBe("/api/llm/records/5");
    expect(s.selected?.id).toBe(5);
    expect(s.detail?.requestBody).toBe('{"model":"gpt-test"}');
    expect(s.detail?.rawResponse).toBe("event: delta");
    // 台账按记录自身任务(7)拉取
    expect(s.modelsTask).toBe("7");
    expect(s.models).toEqual([
      { model: "gpt-test", calls: 2, inputTokens: 5, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ]);
  });

  it("取消选中清空详情;rawView 独立切换", async () => {
    useLlmRecordsStore.setState({ rawView: true, detail: null, selected: null });
    await useLlmRecordsStore.getState().select(null);
    expect(useLlmRecordsStore.getState().detail).toBeNull();
    useLlmRecordsStore.getState().setRawView(false);
    expect(useLlmRecordsStore.getState().rawView).toBe(false);
  });

  it("慢的旧详情响应被丢弃(快速度点行 A→B,慢的 A 详情不落地)", async () => {
    let resolveSlow!: (v: Response) => void;
    const slow = new Promise<Response>((resolve) => (resolveSlow = resolve));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/llm/records/by-model")) return jsonResponse(200, { models: [] });
      if (/\/api\/llm\/records\/5$/.test(url)) return slow; // A 详情慢
      if (/\/api\/llm\/records\/6$/.test(url)) {
        return jsonResponse(200, { ...recordPayload({ id: 6 }), request_body: '{"for":6}' });
      }
      return jsonResponse(200, { records: [recordPayload({ id: 5 }), recordPayload({ id: 6 })], total: 2 });
    });
    await useLlmRecordsStore.getState().load();
    const items = useLlmRecordsStore.getState().items;
    const first = useLlmRecordsStore.getState().select(items[0]); // A(id=5) 慢
    await useLlmRecordsStore.getState().select(items[1]); // B(id=6) 快,先落地
    resolveSlow(jsonResponse(200, { ...recordPayload({ id: 5 }), request_body: '{"for":5}' }));
    await first;
    const s = useLlmRecordsStore.getState();
    expect(s.selected?.id).toBe(6);
    expect(s.detail?.requestBody).toBe('{"for":6}'); // 不会出现 B 头部 + A 请求体的错配
    expect(s.detailLoading).toBe(false);
  });
});

describe("loadModels(按模型 token 汇总)", () => {
  it("跟随当前任务筛选 GET by-model", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        models: [{ model: "gpt-test", calls: 4, input_tokens: 100, output_tokens: 50, cache_read_tokens: 1, cache_write_tokens: 2 }],
      }),
    );
    useLlmRecordsStore.setState({ pickedTask: "7" });
    await useLlmRecordsStore.getState().loadModels();
    const s = useLlmRecordsStore.getState();
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/llm/records/by-model?task=7");
    expect(s.models).toEqual([
      { model: "gpt-test", calls: 4, inputTokens: 100, outputTokens: 50, cacheReadTokens: 1, cacheWriteTokens: 2 },
    ]);
  });

  it("无任务筛选不发请求", async () => {
    await useLlmRecordsStore.getState().loadModels();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("deletePickedTask(按任务删除录制)", () => {
  it("DELETE /api/llm/records?task= 后清筛选并重拉列表+任务", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "DELETE") return jsonResponse(200, { deleted: 9 });
      if (url.includes("/api/llm/records/tasks")) {
        return jsonResponse(200, { tasks: [{ task_id: "8", count: 2 }] });
      }
      return jsonResponse(200, { records: [], total: 0 });
    });
    useLlmRecordsStore.setState({ pickedTask: "7", selected: { ...recordPayload() } as unknown as LlmRecord });
    const ok = await useLlmRecordsStore.getState().deletePickedTask();
    expect(ok).toBe(true);
    const deleteCall = fetchMock.mock.calls.find((c) => (c[1]?.method ?? "GET") === "DELETE");
    expect(String(deleteCall?.[0])).toBe("/api/llm/records?task=7");
    // 删除后清空任务筛选并刷新
    expect(useLlmRecordsStore.getState().pickedTask).toBe("");
    expect(useLlmRecordsStore.getState().selected).toBeNull();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/api/llm/records/tasks"))).toBe(true);
  });

  it("未选任务不发请求", async () => {
    const ok = await useLlmRecordsStore.getState().deletePickedTask();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("录制开关(GET/PUT /api/settings llm_record)", () => {
  it("loadRecordEnabled 读取初始状态", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { llm_record: true }));
    await useLlmRecordsStore.getState().loadRecordEnabled();
    expect(useLlmRecordsStore.getState().recordEnabled).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/settings");
  });

  it("setRecording PUT body 只带 llm_record,成功以响应回显", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { llm_record: true }));
    const ok = await useLlmRecordsStore.getState().setRecording(true);
    expect(ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe(JSON.stringify({ llm_record: true }));
    expect(useLlmRecordsStore.getState().recordEnabled).toBe(true);
    expect(useLlmRecordsStore.getState().recordBusy).toBe(false);
  });

  it("setRecording 失败回退并返回 false", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    const ok = await useLlmRecordsStore.getState().setRecording(true);
    expect(ok).toBe(false);
    expect(useLlmRecordsStore.getState().recordEnabled).toBe(false);
    expect(useLlmRecordsStore.getState().error).toBe("boom");
  });
});
