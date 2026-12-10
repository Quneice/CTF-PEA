// Agent store 测试 — 列表/创建/删除/reset 域(拆分自原 agents.test.ts)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go):
// - GET    /api/agents → {agents:[AgentDTO]}(snake_case;附 mcp_count/skill_count/tool_count)
// - POST   /api/agents body {key,name,description} → AgentDTO(创建自定义 agent)
// - DELETE /api/agents/{key} → {deleted}(内置 400)
// - key 规则镜像 server reAgentKey(小写字母开头,仅小写字母/数字/下划线)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterAgents, useAgentsStore } from "../../useAgentsStore";
import type { AgentProfile } from "../../../lib/types";
import {
  customAgentDto,
  detailPayload,
  jsonResponse,
  listCalls,
  mockEditorRoutes,
} from "./agentsTestUtils";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useAgentsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("列表与检索", () => {
  it("load:GET /api/agents 映射 camelCase(绑定模型/计数)", async () => {
    mockEditorRoutes(fetchMock, "planner");
    await useAgentsStore.getState().load();
    const s = useAgentsStore.getState();
    expect(s.loading).toBe(false);
    expect(s.items).toHaveLength(1);
    const a = s.items[0] as AgentProfile;
    expect(a.key).toBe("planner");
    expect(a.llmProfileId).toBe(5);
    expect(a.maxTurns).toBe(40);
    expect(a.runSeconds).toBe(900);
    expect(a.webSearch).toBe(true);
    expect(a.triggerMergeMode).toBe("all");
    expect(a.mcpCount).toBe(2);
    expect(a.skillCount).toBe(1);
    expect(a.toolCount).toBe(7);
  });

  it("load:失败落 error 且清空列表", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "数据库不可用" })));
    await useAgentsStore.getState().load();
    const s = useAgentsStore.getState();
    expect(s.error).toContain("数据库不可用");
    expect(s.items).toHaveLength(0);
  });

  it("filterAgents:按 key/名称/描述/角色 子串命中", () => {
    const items = [
      { key: "planner", name: "规划者", description: "任务拆解", role: "planner" },
      { key: "recon_bot", name: "侦察机器人", description: "子域名收集", role: "assistant" },
    ] as AgentProfile[];
    expect(filterAgents(items, "规划").map((a) => a.key)).toEqual(["planner"]);
    expect(filterAgents(items, "recon").map((a) => a.key)).toEqual(["recon_bot"]);
    expect(filterAgents(items, "子域名").map((a) => a.key)).toEqual(["recon_bot"]);
    expect(filterAgents(items, "assistant").map((a) => a.key)).toEqual(["recon_bot"]);
    expect(filterAgents(items, "  ")).toHaveLength(2);
  });
});

describe("创建与删除", () => {
  it("create:合法 key POST {key,name,description} 后重拉列表并打开编辑器", async () => {
    const detail = detailPayload({ agent: customAgentDto() });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { agents: [customAgentDto()] }));
      }
      if (url.endsWith("/api/agents") && method === "POST") {
        return Promise.resolve(jsonResponse(200, customAgentDto()));
      }
      if (url.endsWith("/api/agents/recon_bot") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detail));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const key = await useAgentsStore.getState().create("recon_bot", "侦察机器人", "自定义侦查助手");
    expect(key).toBe("recon_bot");
    // create 后 openEditor(newKey) 触发详情加载;检查 POST 本体要回看调用记录
    const postCall = fetchMock.mock.calls.filter((c) => (c[1]?.method as string) === "POST")[0];
    expect(String(postCall[0])).toContain("/api/agents");
    expect(JSON.parse(String(postCall[1]?.body))).toEqual({
      key: "recon_bot",
      name: "侦察机器人",
      description: "自定义侦查助手",
    });
    expect(useAgentsStore.getState().items.map((a) => a.key)).toEqual(["recon_bot"]);
    expect(useAgentsStore.getState().editorKey).toBe("recon_bot");
  });

  it("create:非法 key 客户端拒绝,不发请求", async () => {
    const key = await useAgentsStore.getState().create("Bad-Key", "名称", "");
    expect(key).toBeNull();
    expect(useAgentsStore.getState().error).toContain("key");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("remove:DELETE /api/agents/{key} 后重拉列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/recon_bot") && method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: "recon_bot" }));
      }
      if (url.endsWith("/api/agents") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { agents: [] }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().remove("recon_bot");
    expect(ok).toBe(true);
    expect(useAgentsStore.getState().items).toHaveLength(0);
  });

  it("remove:内置 agent 服务端 400 → error,返回 false", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(400, { error: "内置 agent 不可删除" })));
    const ok = await useAgentsStore.getState().remove("planner");
    expect(ok).toBe(false);
    expect(useAgentsStore.getState().error).toContain("内置");
  });
});

describe("reset(过期响应守卫)", () => {
  it("清空列表/编辑器/草稿/触发器/侧列表", async () => {
    mockEditorRoutes(fetchMock, "planner");
    await useAgentsStore.getState().openEditor("planner");
    useAgentsStore.getState().reset();
    const s = useAgentsStore.getState();
    expect(s.items).toHaveLength(0);
    expect(s.editorKey).toBeNull();
    expect(s.detail).toBeNull();
    expect(s.promptDraft).toBe("");
    expect(s.triggers).toHaveLength(0);
    expect(s.mcpServers).toHaveLength(0);
    expect(s.tools).toHaveLength(0);
    expect(s.preview).toBeNull();
    // 作废在途响应:reset 前编辑器加载确实发起过请求
    expect(listCalls(fetchMock).length).toBeGreaterThan(0);
  });
});
