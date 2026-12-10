// tools store 测试 — 工具管理(内置开关/绑定 + 自定义工具 CRUD/测试 + python 检测)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go + server/customtool.go):
// - GET  /api/tools → {tools:[{key,system,description,schema,agents,enabled,kind,exec,deferred,calls}]}
//   (calls 为运行时账本聚合;exec 仅自定义工具有值)
// - PUT  /api/tools/{key} body {description,schema,agents,enabled}(key 由路径定,不可改)→ {ok}
// - POST /api/tools/{key}/reset → {ok}(非内置 404)
// - POST /api/tools/custom body {key,description,schema,agents,enabled,kind,exec,deferred}
//   kind ∈ command|script|http|shell;http 必须带 ≥1 property 的 schema;key 已存在 409
// - PUT  /api/tools/custom/{key} body 同上(无 key 字段)→ {ok}(只能改自定义,内置 400)
// - DELETE /api/tools/custom/{key} → {deleted}
// - POST /api/tools/custom/test body {kind,exec,params} → {output,is_error}(dry-run 未保存草稿)
// - POST /api/settings/python/detect → {python_interpreter}(未检测到 404)
// - 侧列表:GET /api/agents(绑定勾选)、GET /api/settings(traffic_capture 门控流量工具)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { filterTools, toolBodyFrom, useToolsStore, validateCustomDraft, type CustomToolDraft } from "../useToolsStore";

const BASE = "http://127.0.0.1:18787";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function toolDto(overrides: Record<string, unknown> = {}) {
  return {
    key: "bash",
    system: true,
    description: "执行 shell 命令",
    schema: { type: "object", properties: { command: { type: "string", description: "命令" } }, required: ["command"] },
    agents: ["worker", "planner"],
    enabled: true,
    kind: "builtin",
    exec: null,
    deferred: false,
    calls: 12,
    ...overrides,
  };
}

function customToolDto(overrides: Record<string, unknown> = {}) {
  return toolDto({
    key: "crt_sh",
    system: false,
    description: "crt.sh 证书查询",
    schema: { type: "object", properties: { domain: { type: "string" } }, required: ["domain"] },
    agents: ["recon_bot"],
    kind: "http",
    exec: { method: "GET", url: "https://crt.sh/?q={domain}", headers: {}, body: "", timeout_ms: 15000, proxy: "", use_recording_proxy: false },
    deferred: true,
    calls: 3,
    ...overrides,
  });
}

/** 全套路由桩:工具列表/agents/settings。 */
function mockBaseRoutes(tools: unknown[] = [toolDto(), customToolDto()]) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/tools") && method === "GET") return Promise.resolve(jsonResponse(200, { tools }));
    if (url.endsWith("/api/agents")) {
      return Promise.resolve(
        jsonResponse(200, {
          agents: [
            { id: "3", key: "worker", name: "执行者", builtin: true, enabled: true, role: "worker" },
            { id: "5", key: "recon_bot", name: "侦察机器人", builtin: false, enabled: true, role: "assistant" },
          ],
        }),
      );
    }
    if (url.endsWith("/api/settings")) {
      return Promise.resolve(jsonResponse(200, { traffic_capture: true, web_search_enabled: false }));
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

function callsByUrl(substr: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(substr));
}

function draft(overrides: Partial<CustomToolDraft> = {}): CustomToolDraft {
  return {
    key: "crt_sh",
    description: "crt.sh 证书查询",
    kind: "http",
    schemaText: '{"type":"object","properties":{"domain":{"type":"string"}},"required":["domain"]}',
    agents: ["recon_bot"],
    enabled: true,
    deferred: false,
    exec: { method: "GET", url: "https://crt.sh/?q={domain}", headers: {}, body: "", timeout_ms: 15000 },
    ...overrides,
  };
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useToolsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("load(列表 + 侧列表)", () => {
  it("GET /api/tools 映射 camelCase(calls/deferred/exec);agents 与 captureOn 落地", async () => {
    mockBaseRoutes();
    await useToolsStore.getState().load();
    const s = useToolsStore.getState();
    expect(s.loading).toBe(false);
    expect(s.items).toHaveLength(2);
    const builtin = s.items[0];
    expect(builtin).toMatchObject({
      key: "bash",
      system: true,
      description: "执行 shell 命令",
      agents: ["worker", "planner"],
      enabled: true,
      kind: "builtin",
      calls: 12,
      deferred: false,
    });
    const custom = s.items[1];
    expect(custom).toMatchObject({ key: "crt_sh", system: false, kind: "http", deferred: true, calls: 3 });
    expect(custom.exec).toMatchObject({ method: "GET", url: "https://crt.sh/?q={domain}" });
    expect(s.agents.map((a) => a.key)).toEqual(["worker", "recon_bot"]);
    expect(s.captureOn).toBe(true);
  });

  it("列表失败 → error;侧列表失败不阻塞主列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/tools")) return Promise.resolve(jsonResponse(500, { error: "数据库不可用" }));
      if (url.endsWith("/api/agents") || url.endsWith("/api/settings")) return Promise.reject(new Error("down"));
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    await useToolsStore.getState().load();
    const s = useToolsStore.getState();
    expect(s.error).toBe("数据库不可用");
    expect(s.items).toHaveLength(0);
    expect(s.captureOn).toBe(false); // best-effort 失败回落默认关
  });
});

describe("filterTools(检索)", () => {
  it("key/描述/绑定 agent 子串命中(大小写不敏感)", () => {
    const items = [
      { key: "bash", description: "执行命令", agents: ["worker"] },
      { key: "traffic_search", description: "流量检索", agents: ["auto"] },
    ] as ReturnType<typeof useToolsStore.getState>["items"];
    expect(filterTools(items, "bash")).toHaveLength(1);
    expect(filterTools(items, "流量").map((t) => t.key)).toEqual(["traffic_search"]);
    expect(filterTools(items, "AUTO").map((t) => t.key)).toEqual(["traffic_search"]);
    expect(filterTools(items, "  ")).toHaveLength(2);
  });
});

describe("内置工具:开关与保存", () => {
  it("toggleToolEnabled:乐观翻转 → PUT body {description,schema,agents,enabled:!old};失败回滚", async () => {
    mockBaseRoutes();
    await useToolsStore.getState().load();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tools/bash") && (init?.method ?? "GET").toUpperCase() === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    const tool = useToolsStore.getState().items[0];
    const ok = await useToolsStore.getState().toggleToolEnabled(tool);
    expect(ok).toBe(true);
    const call = callsByUrl("/api/tools/bash")[0];
    expect(call[1]?.method).toBe("PUT");
    const body = JSON.parse(String(call[1]?.body));
    expect(body).toEqual({
      description: "执行 shell 命令",
      schema: tool.schema,
      agents: ["worker", "planner"],
      enabled: false, // 原为 true → 翻转为 false
    });
    expect(useToolsStore.getState().items[0].enabled).toBe(false);

    // 失败回滚:回到本次翻转前的值(false),并落 error
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "数据库不可用" })));
    const rolledBack = await useToolsStore.getState().toggleToolEnabled(useToolsStore.getState().items[0]);
    expect(rolledBack).toBe(false);
    expect(useToolsStore.getState().items[0].enabled).toBe(false);
    expect(useToolsStore.getState().error).toBe("数据库不可用");
  });

  it("updateTool:PUT 保存描述/绑定/参数 schema;resetTool POST reset 后重拉", async () => {
    mockBaseRoutes();
    await useToolsStore.getState().load();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/tools/bash") && method === "PUT") return Promise.resolve(jsonResponse(200, { ok: true }));
      if (url.endsWith("/api/tools/bash/reset") && method === "POST") return Promise.resolve(jsonResponse(200, { ok: true }));
      if (url.endsWith("/api/tools") && method === "GET") return Promise.resolve(jsonResponse(200, { tools: [toolDto()] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const tool = useToolsStore.getState().items[0];
    const ok = await useToolsStore.getState().updateTool("bash", {
      description: "改过的描述",
      schema: tool.schema,
      agents: ["worker"],
      enabled: true,
    });
    expect(ok).toBe(true);
    const put = callsByUrl("/api/tools/bash")[0];
    expect(put[1]?.method).toBe("PUT");
    expect(JSON.parse(String(put[1]?.body))).toEqual({
      description: "改过的描述",
      schema: tool.schema,
      agents: ["worker"],
      enabled: true,
    });

    expect(await useToolsStore.getState().resetTool("bash")).toBe(true);
    const reset = callsByUrl("/api/tools/bash/reset")[0];
    expect(reset[1]?.method).toBe("POST");
    // reset 后重拉列表
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/api/tools") && (c[1]?.method ?? "GET") === "GET")).toBe(true);
  });
});

describe("自定义工具:创建/更新/删除", () => {
  it("validateCustomDraft:key 规则与 http schema 必填(客户端预校验)", () => {
    expect(validateCustomDraft(draft(), true)).toBe("");
    expect(validateCustomDraft(draft({ key: "Bad-Key" }), true)).toContain("key");
    expect(validateCustomDraft(draft({ schemaText: "" }), true)).toContain("Schema"); // http 缺 properties
    expect(validateCustomDraft(draft({ schemaText: "{not json" }), true)).toContain("JSON");
    // 非 http 无 schema 也可(空 schema → 薄壳 {args})
    expect(validateCustomDraft(draft({ kind: "command", schemaText: "", exec: { command: "nmap {target}" } }), true)).toBe("");
    // 更新时不校验 key(路径传入)
    expect(validateCustomDraft(draft({ key: "" }), false)).toBe("");
  });

  it("saveCustomTool(null, draft):POST /api/tools/custom body 含 key/kind/exec/deferred", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tools/custom") && (init?.method ?? "GET").toUpperCase() === "POST") {
        return Promise.resolve(jsonResponse(200, { key: "crt_sh" }));
      }
      if (url.endsWith("/api/tools") && (init?.method ?? "GET").toUpperCase() === "GET") {
        return Promise.resolve(jsonResponse(200, { tools: [toolDto(), customToolDto()] }));
      }
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    const ok = await useToolsStore.getState().saveCustomTool(null, draft());
    expect(ok).toBe(true);
    const post = callsByUrl("/api/tools/custom").filter((c) => (c[1]?.method as string) === "POST")[0];
    expect(String(post[0])).toBe(`${BASE}/api/tools/custom`);
    const body = JSON.parse(String(post[1]?.body));
    expect(body).toMatchObject({
      key: "crt_sh",
      description: "crt.sh 证书查询",
      kind: "http",
      agents: ["recon_bot"],
      enabled: true,
      deferred: false,
    });
    expect(body.schema).toMatchObject({ properties: { domain: { type: "string" } } }); // schemaText 已解析为对象
    expect(body.exec).toMatchObject({ url: "https://crt.sh/?q={domain}", timeout_ms: 15000 });
    // 创建后重拉列表
    expect(useToolsStore.getState().items.map((t) => t.key)).toContain("crt_sh");
  });

  it("saveCustomTool(key, draft):PUT /api/tools/custom/{key}(body 无 key)", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tools/custom/crt_sh") && (init?.method ?? "GET").toUpperCase() === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/tools") && (init?.method ?? "GET").toUpperCase() === "GET") {
        return Promise.resolve(jsonResponse(200, { tools: [customToolDto()] }));
      }
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    const ok = await useToolsStore.getState().saveCustomTool("crt_sh", draft({ description: "改过的描述" }));
    expect(ok).toBe(true);
    const put = callsByUrl("/api/tools/custom/crt_sh")[0];
    expect(put[1]?.method).toBe("PUT");
    const body = JSON.parse(String(put[1]?.body));
    expect(body.description).toBe("改过的描述");
    expect(body).not.toHaveProperty("key"); // key 由路径决定
  });

  it("saveCustomTool:非法 key / http 缺 schema 客户端拒绝不发请求;服务端 409 落 error", async () => {
    mockBaseRoutes();
    expect(await useToolsStore.getState().saveCustomTool(null, draft({ key: "Bad-Key" }))).toBe(false);
    expect(await useToolsStore.getState().saveCustomTool(null, draft({ schemaText: "" }))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(409, { error: "该 key 已存在(内置或自定义工具)" })));
    expect(await useToolsStore.getState().saveCustomTool(null, draft())).toBe(false);
    expect(useToolsStore.getState().error).toContain("已存在");
  });

  it("deleteCustomTool:DELETE /api/tools/custom/{key} 后重拉", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tools/custom/crt_sh") && (init?.method ?? "GET").toUpperCase() === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: "crt_sh" }));
      }
      if (url.endsWith("/api/tools") && (init?.method ?? "GET").toUpperCase() === "GET") {
        return Promise.resolve(jsonResponse(200, { tools: [toolDto()] }));
      }
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    expect(await useToolsStore.getState().deleteCustomTool("crt_sh")).toBe(true);
    expect(callsByUrl("/api/tools/custom/crt_sh")[0][1]?.method).toBe("DELETE");
    expect(useToolsStore.getState().items.map((t) => t.key)).not.toContain("crt_sh");
  });
});

describe("测试面板与 python 检测", () => {
  it("testCustomTool:POST /api/tools/custom/test body {kind,exec,params} → {output,isError}", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, { output: '{"status":200,"body":"ok"}', is_error: false })),
    );
    const r = await useToolsStore.getState().testCustomTool("http", { method: "GET", url: "https://crt.sh/?q={domain}" }, { domain: "example.com" });
    expect(r).toEqual({ output: '{"status":200,"body":"ok"}', isError: false });
    const call = callsByUrl("/api/tools/custom/test")[0];
    expect(call[1]?.method).toBe("POST");
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      kind: "http",
      exec: { method: "GET", url: "https://crt.sh/?q={domain}" },
      params: { domain: "example.com" },
    });
    // is_error 上屏仍可用
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { output: "命令失败", is_error: true })));
    const bad = await useToolsStore.getState().testCustomTool("command", { command: "exit 1" }, {});
    expect(bad.isError).toBe(true);
    expect(bad.output).toBe("命令失败");
  });

  it("detectPython:POST /api/settings/python/detect → pythonInterpreter 落地;404 落 error", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { python_interpreter: "C:/Python312/python.exe" })));
    const p = await useToolsStore.getState().detectPython();
    expect(p).toBe("C:/Python312/python.exe");
    expect(useToolsStore.getState().pythonInterpreter).toBe("C:/Python312/python.exe");
    expect(useToolsStore.getState().pythonDetecting).toBe(false);

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(404, { error: "未检测到 python(python3/python 均不在 PATH)" })));
    const none = await useToolsStore.getState().detectPython();
    expect(none).toBe("");
    expect(useToolsStore.getState().error).toContain("未检测到 python");
  });
});

describe("toolBodyFrom(草稿 → 请求体)", () => {
  it("schemaText 解析为对象;shell 类 exec 空对象;非法 JSON 给 undefined schema", () => {
    const body = toolBodyFrom(draft({ kind: "command", schemaText: "", exec: { command: "nmap {target}", timeout_ms: 5000 } }));
    expect(body).toMatchObject({ kind: "command", schema: {}, exec: { command: "nmap {target}", timeout_ms: 5000 } });
    expect(toolBodyFrom(draft({ schemaText: "{bad" })).schema).toBeUndefined();
  });
});

describe("reset", () => {
  it("清空列表/侧列表/检测状态", async () => {
    mockBaseRoutes();
    await useToolsStore.getState().load();
    useToolsStore.getState().reset();
    const s = useToolsStore.getState();
    expect(s.items).toHaveLength(0);
    expect(s.agents).toHaveLength(0);
    expect(s.captureOn).toBe(false);
    expect(s.pythonInterpreter).toBe("");
    expect(s.error).toBeNull();
  });
});
