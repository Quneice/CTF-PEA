// MCP store 测试 — MCP 服务器管理域(列表/保存/删除/开关/工具拉取/工具刷新/agent 可见性)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go + db/config.go):
// - GET    /api/mcp → {servers:[db.MCPServer]}(args/env 为 JSON 数组/对象;tools 为缓存工具名列表)
// - POST   /api/mcp body 为 db.MCPServer(id=0 新建;>0 更新)→ {id}(新建且 enabled 时服务端自动发现工具)
// - DELETE /api/mcp/{id} → {deleted:id}
// - GET    /api/mcp/{id}/tools → {tools:[{name,description}]}(缓存读)
// - POST   /api/mcp/{id}/refresh → {tools:[{name,description}]}(即时重发现;404 不存在/502 发现失败)
// - GET    /api/visibility/mcp/{id} → {agents:[id串]}(对 mcp 资源可见的 agent)
// - POST   /api/visibility/toggle body {agent_id(string),kind,resource_id,visible} → {ok}
//   (server pgToggleVisibility:agent_id 带 ,string 标签 → 必须发数字串字符串;kind="mcp")
// - 侧列表(best-effort):GET /api/agents(可见性勾选)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { kvToText, parseEnvText, useMcpStore } from "../useMcpStore";

const BASE = "http://127.0.0.1:18787";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

/** GET /api/mcp 的行(一个 stdio + 一个 http;tools 为服务端缓存的工具名)。 */
function serverDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "filesystem",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/data"],
    env: { API_KEY: "k1" },
    url: "",
    enabled: true,
    insecure: false,
    tools: ["read_file", "write_file"],
    ...overrides,
  };
}

/** 全套路由桩:列表/agents/可见性/工具/保存/删除(列表可变,DELETE 生效)。 */
function mockBaseRoutes(servers: unknown[] = [serverDto(), serverDto({ id: 2, name: "remote", transport: "http", url: "https://mcp.example.com/mcp", command: "", args: [], env: {}, tools: [] })]) {
  const list = [...servers];
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/mcp") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { servers: list }));
    }
    if (url.endsWith("/api/mcp") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number };
      return Promise.resolve(jsonResponse(200, { id: body.id ?? 7 }));
    }
    if (/\/api\/mcp\/\d+$/.test(url) && method === "DELETE") {
      const id = Number(url.split("/").pop());
      const at = list.findIndex((s) => (s as { id?: number }).id === id);
      if (at >= 0) list.splice(at, 1);
      return Promise.resolve(jsonResponse(200, { deleted: id }));
    }
    if (url.endsWith("/api/mcp/1/tools?full=1")) {
      return Promise.resolve(
        jsonResponse(200, { tools: [{ name: "read_file", description: "读文件" }, { name: "write_file", description: "" }, { name: "list_dir", description: "" }] }),
      );
    }
    if (url.endsWith("/api/mcp/1/tools")) {
      return Promise.resolve(
        jsonResponse(200, { tools: [{ name: "read_file", description: "读文件" }, { name: "write_file", description: "" }] }),
      );
    }
    if (url.endsWith("/api/mcp/1/refresh")) {
      return Promise.resolve(
        jsonResponse(200, { tools: [{ name: "read_file", description: "读文件" }, { name: "list_dir", description: "列目录" }] }),
      );
    }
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
    if (/\/api\/visibility\/mcp\/\d+$/.test(url) && method === "GET") {
      return Promise.resolve(jsonResponse(200, { agents: ["3"] }));
    }
    if (url.endsWith("/api/visibility/toggle") && method === "POST") {
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

function callsByUrl(substr: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(substr));
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useMcpStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("纯函数(env 文本 ↔ 记录)", () => {
  it("parseEnvText:逐行 KEY=VALUE,忽略空行与无 = 的行", () => {
    expect(parseEnvText("API_KEY=abc\nFOO=bar=1\n\n垃圾行\n  SP =  x ")).toEqual({
      API_KEY: "abc",
      FOO: "bar=1",
      SP: "x",
    });
  });
  it("kvToText:记录 → 每行 KEY=VALUE(往返一致)", () => {
    const text = kvToText({ A: "1", B: "x=y" });
    expect(parseEnvText(text)).toEqual({ A: "1", B: "x=y" });
  });
});

describe("load(列表 + agents 侧列表 + 逐服务器可见性)", () => {
  it("映射 servers 并回填每个服务器的可见 agent;agents 失败不阻塞", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/api/agents")) return Promise.reject(new Error("agents 挂了"));
      if (url.endsWith("/api/mcp") && (init?.method ?? "GET").toUpperCase() === "GET") {
        return Promise.resolve(jsonResponse(200, { servers: [serverDto()] }));
      }
      if (/\/api\/visibility\/mcp\/\d+$/.test(url)) return Promise.resolve(jsonResponse(200, { agents: ["3", "5"] }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useMcpStore.getState().load();
    const s = useMcpStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ id: 1, name: "filesystem", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/data"], env: { API_KEY: "k1" }, tools: ["read_file", "write_file"] });
    expect(s.visibility[1]).toEqual(["3", "5"]);
    expect(s.agents).toEqual([]);
  });

  it("列表失败 → error 落地、items 清空", async () => {
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/mcp")) return Promise.resolve(jsonResponse(500, { error: "库挂了" }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useMcpStore.getState().load();
    const s = useMcpStore.getState();
    expect(s.error).toContain("库挂了");
    expect(s.items).toEqual([]);
    expect(s.loading).toBe(false);
  });
});

describe("save(新建/编辑校验与请求体)", () => {
  it("stdio 新建:缺 command 报错不发请求;齐全时 POST 无 id 的完整体并重拉列表", async () => {
    mockBaseRoutes();
    const bad = await useMcpStore.getState().save({ id: null, name: "fs", transport: "stdio", command: "  ", argsText: "", url: "", envText: "", insecure: false, enabled: true });
    expect(bad).toBe(false);
    expect(useMcpStore.getState().error).toContain("启动命令");
    expect(callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST")).toHaveLength(0);

    const ok = await useMcpStore.getState().save({
      id: null,
      name: " fs ",
      transport: "stdio",
      command: "npx",
      argsText: "-y  @mcp/server /data",
      url: "",
      envText: "API_KEY=k1",
      insecure: false,
      enabled: true,
    });
    expect(ok).toBe(true);
    const posts = callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({
      id: 0,
      name: "fs",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@mcp/server", "/data"],
      env: { API_KEY: "k1" },
      url: "",
      enabled: true,
      insecure: false,
      tool_filter: [],
    });
    expect(useMcpStore.getState().error).toBeNull();
  });

  it("http 新建:缺 url 报错;url+insecure+env(作请求头)进 body", async () => {
    mockBaseRoutes();
    const bad = await useMcpStore.getState().save({ id: null, name: "r", transport: "http", command: "", argsText: "", url: "  ", envText: "", insecure: false, enabled: true });
    expect(bad).toBe(false);
    expect(useMcpStore.getState().error).toContain("URL");

    await useMcpStore.getState().save({
      id: null,
      name: "remote",
      transport: "http",
      command: "",
      argsText: "",
      url: "https://mcp.example.com/mcp",
      envText: "Authorization=Bearer t1",
      insecure: true,
      enabled: true,
    });
    const posts = callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({
      transport: "http",
      url: "https://mcp.example.com/mcp",
      command: "",
      args: [],
      env: { Authorization: "Bearer t1" },
      insecure: true,
    });
  });

  it("sse 同样要求 url(旧版 SSE 地址填 /sse);编辑时带原 id 且沿用 enabled", async () => {
    mockBaseRoutes();
    await useMcpStore.getState().save({ id: 1, name: "legacy", transport: "sse", command: "", argsText: "", url: "https://mcp.example.com/sse", envText: "", insecure: false, enabled: false });
    const posts = callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({ id: 1, transport: "sse", enabled: false });
  });
});

describe("toggleEnabled / remove", () => {
  it("toggleEnabled:整单回传仅翻转 enabled", async () => {
    mockBaseRoutes();
    useMcpStore.setState({
      items: [{ id: 1, name: "filesystem", transport: "stdio", command: "npx", args: [], env: {}, url: "", enabled: true, insecure: false, tools: [] }],
    });
    const ok = await useMcpStore.getState().toggleEnabled(useMcpStore.getState().items[0]);
    expect(ok).toBe(true);
    const posts = callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({ id: 1, enabled: false });
  });

  it("remove:DELETE /api/mcp/{id} 并重拉;清掉本地可见性与选中工具", async () => {
    mockBaseRoutes();
    await useMcpStore.getState().load();
    useMcpStore.setState({ tools: [{ name: "read_file", description: "" }], visibility: { 1: ["3"] } });
    const ok = await useMcpStore.getState().remove(1);
    expect(ok).toBe(true);
    expect(callsByUrl("/api/mcp/1").some((c) => (c[1]?.method ?? "GET") === "DELETE")).toBe(true);
    const s = useMcpStore.getState();
    expect(s.items.find((i) => i.id === 1)).toBeUndefined();
    expect(s.visibility[1]).toBeUndefined();
    expect(s.tools).toEqual([]);
  });

  it("remove 失败 → error 落地返回 false", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (/\/api\/mcp\/9$/.test(url)) return Promise.resolve(jsonResponse(500, { error: "外键约束" }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    const ok = await useMcpStore.getState().remove(9);
    expect(ok).toBe(false);
    expect(useMcpStore.getState().error).toContain("外键约束");
  });
});

describe("tools(loadTools / refreshTools)", () => {
  it("loadTools:GET /api/mcp/{id}/tools → tools 映射(name/description)", async () => {
    mockBaseRoutes();
    await useMcpStore.getState().loadTools(1);
    const s = useMcpStore.getState();
    expect(s.toolsLoading).toBe(false);
    expect(s.tools).toEqual([
      { name: "read_file", description: "读文件" },
      { name: "write_file", description: "" },
    ]);
  });

  it("refreshTools:POST /api/mcp/{id}/refresh → 新工具落地并重拉列表;失败 error 落地", async () => {
    mockBaseRoutes();
    const ok = await useMcpStore.getState().refreshTools(1);
    expect(ok).toBe(true);
    expect(useMcpStore.getState().tools.map((t) => t.name)).toEqual(["read_file", "list_dir"]);
    expect(useMcpStore.getState().refreshing).toBe(false);
    expect(callsByUrl("/api/mcp").some((c) => (c[1]?.method ?? "GET") === "GET")).toBe(true);

    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/mcp/2/refresh")) return Promise.resolve(jsonResponse(502, { error: "工具发现失败：连接拒绝" }));
      if (url.endsWith("/api/mcp")) return Promise.resolve(jsonResponse(200, { servers: [] }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    const bad = await useMcpStore.getState().refreshTools(2);
    expect(bad).toBe(false);
    expect(useMcpStore.getState().error).toContain("连接拒绝");
  });
});

describe("visibility(agent 可见性)", () => {
  it("toggleVisibility:POST /api/visibility/toggle{agent_id,kind:'mcp',resource_id,visible} 后回查回填", async () => {
    mockBaseRoutes();
    await useMcpStore.getState().load();
    expect(useMcpStore.getState().visibility[1]).toEqual(["3"]);
    const ok = await useMcpStore.getState().toggleVisibility(1, "3");
    expect(ok).toBe(true);
    const toggles = callsByUrl("/api/visibility/toggle");
    expect(toggles).toHaveLength(1);
    expect(JSON.parse(String(toggles[0][1]?.body))).toEqual({ agent_id: "3", kind: "mcp", resource_id: 1, visible: false });
    expect(useMcpStore.getState().visibility[1]).toEqual(["3"]);
  });

  it("toggleVisibility 失败 → error 落地", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/visibility/toggle")) return Promise.resolve(jsonResponse(500, { error: "库挂了" }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    const ok = await useMcpStore.getState().toggleVisibility(1, "3");
    expect(ok).toBe(false);
    expect(useMcpStore.getState().error).toContain("库挂了");
  });
});

describe("MCP 工具范围(tool_filter)", () => {
  it("mapMcpServer 映射 tool_filter;save 发送 tool_filter;loadToolOptions 走 ?full=1", async () => {
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/mcp") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { servers: [serverDto({ id: 4, name: "group", tool_filter: ["t1", "t2"] })] }));
      }
      if (url.endsWith("/api/agents")) return Promise.resolve(jsonResponse(200, { agents: [] }));
      if (/\/api\/visibility\/mcp\/\d+$/.test(url)) return Promise.resolve(jsonResponse(200, { agents: [] }));
      if (url.endsWith("/api/mcp/4/tools?full=1")) {
        return Promise.resolve(jsonResponse(200, { tools: [{ name: "t1", description: "" }, { name: "t2", description: "" }, { name: "t3", description: "" }] }));
      }
      if (url.endsWith("/api/mcp") && method === "POST") return Promise.resolve(jsonResponse(200, { id: 4 }));
      return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
    });

    await useMcpStore.getState().load();
    expect(useMcpStore.getState().items[0].toolFilter).toEqual(["t1", "t2"]);

    const ok = await useMcpStore.getState().save({
      id: 4, name: "group", transport: "http", command: "", argsText: "", url: "https://mcp.example.com/mcp",
      envText: "", insecure: false, enabled: true, toolFilter: ["t1"],
    });
    expect(ok).toBe(true);
    const posts = callsByUrl("/api/mcp").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({ tool_filter: ["t1"] });

    await useMcpStore.getState().loadToolOptions(4);
    expect(useMcpStore.getState().toolOptions.map((t) => t.name)).toEqual(["t1", "t2", "t3"]);
  });
});
