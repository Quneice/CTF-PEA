// Task 19:Agent 管理 + 编辑器 store 契约测试。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go + server/triggers.go):
// - GET    /api/agents → {agents:[AgentDTO]}(snake_case;附 mcp_count/skill_count/tool_count)
// - POST   /api/agents body {key,name,description} → AgentDTO(创建自定义 agent)
// - DELETE /api/agents/{key} → {deleted}(内置 400)
// - GET    /api/agents/{key} → {agent,prompt,variables,versions,visibility,llm_profiles,
//          wrapup_prompt,wrapup_default,wrapup_max_turns,wrapup_max_turns_default,
//          task_timeout_wrapup_supported,task_timeout_wrapup_prompt,task_timeout_wrapup_default,
//          task_timeout_wrapup_max_turns,task_timeout_wrapup_max_turns_default}
// - PUT    /api/agents/{key}/prompt body {template,note} → {version}
// - POST   /api/agents/{key}/prompt/reset → {version}
// - POST   /api/agents/{key}/prompt/preview body {template,sample} → {rendered,error?}(恒 200)
// - PUT    /api/agents/{key}/wrapup body {prompt,max_turns} → {ok}
// - POST   /api/agents/{key}/wrapup/reset → {ok,wrapup_default,wrapup_max_turns_default}
// - PUT    /api/agents/{key}/wrapup/task-timeout body {prompt,max_turns}(分端点!)
// - POST   /api/agents/{key}/wrapup/task-timeout/reset
// - PUT    /api/agents/{key}/config body(全可选字段;llm_profile_id 三态:缺省不动/null 解绑/数字绑定)
// - GET/PUT /api/agents/{key}/visibility body {mcp:number[],skill:string[]}
// - GET    /api/agents/{key}/triggers → {triggers};POST /api/agents/{key}/triggers
// - PATCH  /api/triggers/{id}、DELETE /api/triggers/{id}(无 agent key 前缀!)
// - PUT    /api/tools/{key} body {description,schema,agents,enabled}(工具绑定翻转)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configBody,
  filterAgents,
  triggerBody,
  useAgentsStore,
  validateTriggerDraft,
  type AgentConfigDraft,
  type AgentEditorDetail,
  type TriggerDraft,
} from "../useAgentsStore";
import type { AgentProfile, AgentTrigger } from "../../lib/types";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

/** 列表 DTO(server AgentDTO snake_case;id 为数字串)。 */
function agentDto(overrides: Record<string, unknown> = {}) {
  return {
    id: "3",
    key: "planner",
    name: "规划者",
    description: "任务拆解与规划",
    role: "planner",
    builtin: true,
    enabled: true,
    max_turns: 40,
    run_seconds: 900,
    web_search: true,
    interactive_shell: false,
    llm_profile_id: 5,
    trigger_run_mode: "serial",
    trigger_merge_mode: "all",
    trigger_max_parallel: 5,
    mcp_count: 2,
    skill_count: 1,
    tool_count: 7,
    ...overrides,
  };
}

/** 自定义 agent DTO(触发器/删除用例用)。 */
function customAgentDto(overrides: Record<string, unknown> = {}) {
  return agentDto({
    id: "12",
    key: "recon_bot",
    name: "侦察机器人",
    description: "自定义侦查助手",
    role: "assistant",
    builtin: false,
    max_turns: 0,
    llm_profile_id: null,
    mcp_count: 0,
    skill_count: 0,
    tool_count: 0,
    ...overrides,
  });
}

/** 编辑器详情(server pgGetAgent 响应)。 */
function detailPayload(overrides: Record<string, unknown> = {}) {
  return {
    agent: agentDto(),
    prompt: "目标：{{.Goal}}",
    variables: [
      { name: "Goal", description: "任务目标", example: "渗透 example.com", source: "task" },
      { name: "Now", description: "服务端当前时间", example: "2026-11-23 10:00:00", source: "runtime" },
    ],
    versions: [
      { version: 3, template_text: "v3 模板", note: "手工调整", ts: "2026-11-22T10:00:00Z" },
      { version: 2, template_text: "v2 模板", note: "", ts: "2026-11-21T10:00:00Z" },
    ],
    visibility: { mcp: [1, 2], skill: ["nmap-guide"] },
    llm_profiles: [
      { id: 5, name: "主力模型", model: "gpt-x", is_default: true },
      { id: 6, name: "备用模型", model: "m-2", is_default: false },
    ],
    wrapup_prompt: "自定义收尾词",
    wrapup_default: "内置收尾默认",
    wrapup_max_turns: 4,
    wrapup_max_turns_default: 5,
    task_timeout_wrapup_supported: true,
    task_timeout_wrapup_prompt: "任务超时收尾词",
    task_timeout_wrapup_default: "内置任务超时收尾",
    task_timeout_wrapup_max_turns: 3,
    task_timeout_wrapup_max_turns_default: 5,
    ...overrides,
  };
}

function triggerDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    agent_key: "recon_bot",
    enabled: true,
    interval_sec: 300,
    on_finding: true,
    on_goal_met: false,
    on_task_timeout: false,
    on_tool_call: false,
    on_task_create: false,
    interval_message: "继续巡检",
    finding_message: "分析新发现",
    goal_message: "",
    task_timeout_message: "",
    tool_call_message: "",
    task_create_message: "",
    tool_names: [],
    last_fire: "2026-11-22T09:00:00Z",
    ...overrides,
  };
}

/** 编辑器全套端点路由(详情/侧列表/设置/触发器),可按 URL+方法覆写。 */
function mockEditorRoutes(agentKey: string, detail = detailPayload(), triggers: unknown[] = []) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/agents") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { agents: [detail.agent] }));
    }
    if (url.endsWith(`/api/agents/${agentKey}`) && method === "GET") {
      return Promise.resolve(jsonResponse(200, detail));
    }
    if (url.endsWith(`/api/agents/${agentKey}/triggers`) && method === "GET") {
      return Promise.resolve(jsonResponse(200, { triggers }));
    }
    if (url.endsWith("/api/mcp")) {
      return Promise.resolve(
        jsonResponse(200, {
          servers: [
            { id: 1, name: "nuclei", transport: "stdio", enabled: true },
            { id: 2, name: "burp", transport: "http", enabled: false },
          ],
        }),
      );
    }
    if (url.endsWith("/api/skills")) {
      return Promise.resolve(
        jsonResponse(200, {
          skills: [{ name: "nmap-guide", description: "Nmap 使用指南", files: [], calls: 2, tasks: 1, usage_agents: ["worker"] }],
        }),
      );
    }
    if (url.endsWith("/api/tools")) {
      return Promise.resolve(
        jsonResponse(200, {
          tools: [
            { key: "bash", system: true, description: "执行命令", agents: ["worker"], enabled: true, kind: "builtin", schema: { type: "object" } },
            { key: "traffic_search", system: true, description: "流量检索", agents: ["auto"], enabled: true, kind: "builtin", schema: {} },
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

function lastCall(): { url: string; method: string; body: Record<string, unknown> } {
  const calls = fetchMock.mock.calls;
  const last = calls[calls.length - 1];
  return {
    url: String(last[0]),
    method: ((last[1]?.method as string) ?? "GET").toUpperCase(),
    body: last[1]?.body ? (JSON.parse(String(last[1].body)) as Record<string, unknown>) : {},
  };
}

function listCalls(): string[] {
  return fetchMock.mock.calls.map((c) => `${(c[1]?.method as string) ?? "GET"} ${String(c[0])}`);
}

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
    mockEditorRoutes("planner");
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
  it("create:合法 key POST {key,name,description} 后重拉列表", async () => {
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

describe("编辑器详情 openEditor", () => {
  it("GET /agents/{key} 映射详情 + 预填分区草稿 + 并行拉侧列表", async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    const s = useAgentsStore.getState();
    expect(s.editorKey).toBe("planner");
    expect(s.editorLoading).toBe(false);
    const d = s.detail as AgentEditorDetail;
    expect(d.agent.key).toBe("planner");
    expect(d.agent.runSeconds).toBe(900);
    expect(d.prompt).toBe("目标：{{.Goal}}");
    expect(d.variables.map((v) => v.name)).toEqual(["Goal", "Now"]);
    expect(d.versions[0]).toEqual({ version: 3, template: "v3 模板", note: "手工调整", createdAt: "2026-11-22T10:00:00Z" });
    expect(d.visibility).toEqual({ mcp: [1, 2], skill: ["nmap-guide"] });
    expect(d.llmProfiles[0]).toEqual({ id: 5, name: "主力模型", model: "gpt-x", isDefault: true });
    expect(d.wrapupPrompt).toBe("自定义收尾词");
    expect(d.wrapupDefault).toBe("内置收尾默认");
    expect(d.wrapupMaxTurns).toBe(4);
    expect(d.taskTimeoutSupported).toBe(true);
    expect(d.taskTimeoutPrompt).toBe("任务超时收尾词");
    expect(d.taskTimeoutMaxTurns).toBe(3);
    // 分区草稿预填
    expect(s.promptDraft).toBe("目标：{{.Goal}}");
    expect(s.wrapupDraft).toBe("自定义收尾词");
    expect(s.wrapupTurnsDraft).toBe("4");
    expect(s.taskTimeoutDraft).toBe("任务超时收尾词");
    expect(s.taskTimeoutTurnsDraft).toBe("3");
    expect(s.configDraft).toEqual({
      maxTurns: "40",
      runSeconds: "900",
      webSearch: true,
      interactiveShell: false,
      llmProfileId: "5",
    });
    // 侧列表 + 门控
    expect(s.mcpServers.map((m) => m.name)).toEqual(["nuclei", "burp"]);
    expect(s.skills.map((k) => k.name)).toEqual(["nmap-guide"]);
    expect(s.tools.map((t) => t.key)).toEqual(["bash", "traffic_search"]);
    expect(s.trafficCaptureOn).toBe(true);
    expect(s.webSearchGlobalOn).toBe(false);
  });

  it("内置 agent 不拉触发器;404 落 editorError", async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    expect(listCalls().some((c) => c.includes("/triggers"))).toBe(false);

    fetchMock.mockReset();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(404, { error: "agent not found" })));
    await useAgentsStore.getState().openEditor("ghost");
    const s = useAgentsStore.getState();
    expect(s.editorError).toContain("agent not found");
    expect(s.detail).toBeNull();
  });
});

describe("prompt 分区(保存/恢复默认/预览)", () => {
  beforeEach(async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    fetchMock.mockClear();
  });

  it("savePrompt:PUT /agents/{key}/prompt body {template,note},成功后重拉详情", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/prompt") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { version: 4 }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    useAgentsStore.getState().setPromptDraft("新模板 {{.Goal}}");
    const ok = await useAgentsStore.getState().savePrompt("调整目标段");
    expect(ok).toBe(true);
    expect(lastCall().method).toBe("GET"); // 保存后重拉详情
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/prompt") && c[1]?.method === "PUT");
    expect(put).toBeTruthy();
    expect(JSON.parse(String(put![1]?.body))).toEqual({ template: "新模板 {{.Goal}}", note: "调整目标段" });
  });

  it("resetPrompt:POST /agents/{key}/prompt/reset 后重拉详情", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/prompt/reset") && method === "POST") {
        return Promise.resolve(jsonResponse(200, { version: 5 }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().resetPrompt();
    expect(ok).toBe(true);
    const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/prompt/reset"));
    expect(post).toBeTruthy();
    expect(post![1]?.method).toBe("POST");
  });

  it("previewPrompt:POST body {template,sample};渲染结果上屏", async () => {
    fetchMock.mockImplementation((): Promise<Response> =>
      Promise.resolve(jsonResponse(200, { rendered: "目标：渗透 example.com(渲染于 10:00)" })),
    );
    useAgentsStore.getState().setPromptDraft("目标：{{.Goal}}");
    await useAgentsStore.getState().previewPrompt({ Goal: "渗透 example.com" });
    const s = useAgentsStore.getState();
    expect(s.previewing).toBe(false);
    expect(s.preview?.rendered).toContain("渗透 example.com");
    const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/prompt/preview"));
    expect(JSON.parse(String(post![1]?.body))).toEqual({
      template: "目标：{{.Goal}}",
      sample: { Goal: "渗透 example.com" },
    });
  });

  it("previewPrompt:服务端渲染错误(error 字段)上屏为错误", async () => {
    fetchMock.mockImplementation((): Promise<Response> =>
      Promise.resolve(jsonResponse(200, { rendered: "", error: "变量 {{.Nope}} 不在该 agent 允许列表" })),
    );
    useAgentsStore.getState().setPromptDraft("{{.Nope}}");
    await useAgentsStore.getState().previewPrompt();
    expect(useAgentsStore.getState().preview?.error).toContain("{{.Nope}}");
  });
});

describe("wrapup 分区(per-run 与 task-timeout 分端点)", () => {
  beforeEach(async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    fetchMock.mockClear();
  });

  it("saveWrapup:PUT /agents/{key}/wrapup body {prompt,max_turns}", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/wrapup") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    useAgentsStore.getState().setWrapupDraft("收尾词 v2", "6");
    const ok = await useAgentsStore.getState().saveWrapup();
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/wrapup") && c[1]?.method === "PUT");
    expect(put).toBeTruthy();
    expect(String(put![0])).toContain("/api/agents/planner/wrapup");
    expect(JSON.parse(String(put![1]?.body))).toEqual({ prompt: "收尾词 v2", max_turns: 6 });
  });

  it("resetWrapup:POST /agents/{key}/wrapup/reset(独立端点)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/wrapup/reset") && method === "POST") {
        return Promise.resolve(jsonResponse(200, { ok: true, wrapup_default: "内置收尾默认", wrapup_max_turns_default: 5 }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().resetWrapup();
    expect(ok).toBe(true);
    const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/wrapup/reset"));
    expect(post).toBeTruthy();
    expect(String(post![0])).toContain("/api/agents/planner/wrapup/reset");
    expect(post![1]?.method).toBe("POST");
  });

  it("saveTaskTimeoutWrapup:PUT /agents/{key}/wrapup/task-timeout(不串到 /wrapup)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/wrapup/task-timeout") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    useAgentsStore.getState().setTaskTimeoutDraft("任务超时收尾 v2", "2");
    const ok = await useAgentsStore.getState().saveTaskTimeoutWrapup();
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find(
      (c) => String(c[0]).endsWith("/wrapup/task-timeout") && c[1]?.method === "PUT",
    );
    expect(put).toBeTruthy();
    expect(JSON.parse(String(put![1]?.body))).toEqual({ prompt: "任务超时收尾 v2", max_turns: 2 });
    // 不应误发到 per-run 端点
    expect(listCalls().some((c) => c.endsWith("/wrapup") && c.startsWith("PUT"))).toBe(false);
  });

  it("resetTaskTimeoutWrapup:POST /agents/{key}/wrapup/task-timeout/reset(独立端点)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/wrapup/task-timeout/reset") && method === "POST") {
        return Promise.resolve(
          jsonResponse(200, { ok: true, task_timeout_wrapup_default: "内置任务超时收尾", task_timeout_wrapup_max_turns_default: 5 }),
        );
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().resetTaskTimeoutWrapup();
    expect(ok).toBe(true);
    const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/wrapup/task-timeout/reset"));
    expect(post).toBeTruthy();
    expect(post![1]?.method).toBe("POST");
  });
});

describe("高级配置(configBody + PUT /config)", () => {
  it("configBody:全量字段 snake_case 映射", () => {
    const draft: AgentConfigDraft = {
      maxTurns: "40",
      runSeconds: "900",
      webSearch: true,
      interactiveShell: false,
      llmProfileId: "5",
    };
    expect(configBody(draft, "worker")).toEqual({
      llm_profile_id: 5,
      max_turns: 40,
      run_seconds: 900,
      web_search: true,
      interactive_shell: false,
    });
  });

  it("configBody:llm_profile_id 三态 — 空串=显式解绑(null)", () => {
    expect(configBody({ maxTurns: "", runSeconds: "", webSearch: false, interactiveShell: false, llmProfileId: "" }, "worker")).toMatchObject({
      llm_profile_id: null,
    });
  });

  it("configBody:mainagent 不含轮次/墙钟(保留搜索/shell);goals 裁掉全部隐藏字段", () => {
    const draft: AgentConfigDraft = {
      maxTurns: "40",
      runSeconds: "900",
      webSearch: true,
      interactiveShell: true,
      llmProfileId: "5",
    };
    // 上游语义:mainagent/goals 不展示轮次与墙钟;web_search/interactive_shell 仅 goals 不展示
    const main = configBody(draft, "mainagent");
    expect(main).toEqual({ llm_profile_id: 5, web_search: true, interactive_shell: true });
    const goals = configBody(draft, "goals");
    expect(goals).toEqual({ llm_profile_id: 5 });
  });

  it("saveConfig:PUT /agents/{key}/config 后重拉详情", async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/config") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/agents/planner") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailPayload()));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    useAgentsStore.getState().setConfigDraft({ maxTurns: "80", llmProfileId: "" });
    const ok = await useAgentsStore.getState().saveConfig();
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/config"));
    expect(put).toBeTruthy();
    const body = JSON.parse(String(put![1]?.body)) as Record<string, unknown>;
    expect(body.max_turns).toBe(80);
    expect(body.llm_profile_id).toBeNull(); // 显式解绑
  });
});

describe("可见性(visibility PUT body)", () => {
  beforeEach(async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    fetchMock.mockClear();
  });

  it("setVisibility:PUT body {mcp,skill} 且乐观更新本地", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/planner/visibility") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().setVisibility([1], ["nmap-guide", "new-skill"]);
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/visibility"));
    expect(put).toBeTruthy();
    expect(put![1]?.method).toBe("PUT");
    expect(JSON.parse(String(put![1]?.body))).toEqual({ mcp: [1], skill: ["nmap-guide", "new-skill"] });
    expect(useAgentsStore.getState().detail?.visibility).toEqual({ mcp: [1], skill: ["nmap-guide", "new-skill"] });
  });

  it("setVisibility:失败回滚到旧可见性并落 error", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "数据库错误" })));
    const before = useAgentsStore.getState().detail?.visibility;
    const ok = await useAgentsStore.getState().setVisibility([], []);
    expect(ok).toBe(false);
    expect(useAgentsStore.getState().detail?.visibility).toEqual(before);
    expect(useAgentsStore.getState().error).toContain("数据库错误");
  });
});

describe("工具绑定(PUT /api/tools/{key})", () => {
  it("toggleToolBinding:翻转 agents 后 PUT {description,schema,agents,enabled};失败回滚", async () => {
    mockEditorRoutes("planner");
    await useAgentsStore.getState().openEditor("planner");
    fetchMock.mockClear();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "更新失败" })));
    const bash = useAgentsStore.getState().tools.find((t) => t.key === "bash");
    expect(bash?.agents).toEqual(["worker"]);
    const ok = await useAgentsStore.getState().toggleToolBinding(bash!);
    expect(ok).toBe(false);
    // 回滚:仍是原绑定
    expect(useAgentsStore.getState().tools.find((t) => t.key === "bash")?.agents).toEqual(["worker"]);

    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, { ok: true })));
    const ok2 = await useAgentsStore.getState().toggleToolBinding(bash!);
    expect(ok2).toBe(true);
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/tools/bash"));
    expect(put).toBeTruthy();
    expect(put![1]?.method).toBe("PUT");
    expect(JSON.parse(String(put![1]?.body))).toEqual({
      description: "执行命令",
      schema: { type: "object" },
      agents: ["worker", "planner"],
      enabled: true,
    });
    expect(useAgentsStore.getState().tools.find((t) => t.key === "bash")?.agents).toEqual(["worker", "planner"]);
  });
});

describe("触发器(自定义 agent CRUD)", () => {
  beforeEach(async () => {
    const detail = detailPayload({ agent: customAgentDto() });
    mockEditorRoutes("recon_bot", detail, [triggerDto()]);
    await useAgentsStore.getState().openEditor("recon_bot");
    fetchMock.mockClear();
  });

  it("openEditor:自定义 agent 拉取触发器并映射 camelCase", () => {
    const s = useAgentsStore.getState();
    const t = s.triggers[0] as AgentTrigger;
    expect(t.id).toBe(9);
    expect(t.agentKey).toBe("recon_bot");
    expect(t.intervalSec).toBe(300);
    expect(t.onFinding).toBe(true);
    expect(t.intervalMessage).toBe("继续巡检");
    expect(t.findingMessage).toBe("分析新发现");
    expect(t.lastFire).toBe("2026-11-22T09:00:00Z");
  });

  it("triggerBody:全字段 snake_case 映射", () => {
    const draft: TriggerDraft = {
      enabled: true,
      intervalSec: 600,
      onFinding: true,
      onGoalMet: false,
      onTaskTimeout: true,
      onToolCall: true,
      onTaskCreate: false,
      intervalMessage: "每 10 分钟巡检",
      findingMessage: "分析",
      goalMessage: "",
      taskTimeoutMessage: "超时总结",
      toolCallMessage: "检查调用",
      taskCreateMessage: "",
      toolNames: ["bash", "nmap"],
    };
    expect(triggerBody(draft)).toEqual({
      enabled: true,
      interval_sec: 600,
      on_finding: true,
      on_goal_met: false,
      on_task_timeout: true,
      on_tool_call: true,
      on_task_create: false,
      interval_message: "每 10 分钟巡检",
      finding_message: "分析",
      goal_message: "",
      task_timeout_message: "超时总结",
      tool_call_message: "检查调用",
      task_create_message: "",
      tool_names: ["bash", "nmap"],
    });
  });

  it("validateTriggerDraft:无条件 → 拒绝;on_tool_call 无工具 → 拒绝", () => {
    const empty: TriggerDraft = {
      enabled: true, intervalSec: 0, onFinding: false, onGoalMet: false,
      onTaskTimeout: false, onToolCall: false, onTaskCreate: false,
      intervalMessage: "", findingMessage: "", goalMessage: "",
      taskTimeoutMessage: "", toolCallMessage: "", taskCreateMessage: "", toolNames: [],
    };
    expect(validateTriggerDraft(empty)).toContain("触发条件");
    expect(validateTriggerDraft({ ...empty, onToolCall: true })).toContain("工具");
    expect(validateTriggerDraft({ ...empty, intervalSec: 60 })).toBe("");
    expect(validateTriggerDraft({ ...empty, onToolCall: true, toolNames: ["bash"] })).toBe("");
  });

  it("createTrigger:校验失败不发请求;通过后 POST /agents/{key}/triggers 并入列表", async () => {
    const empty: TriggerDraft = {
      enabled: true, intervalSec: 0, onFinding: false, onGoalMet: false,
      onTaskTimeout: false, onToolCall: false, onTaskCreate: false,
      intervalMessage: "", findingMessage: "", goalMessage: "",
      taskTimeoutMessage: "", toolCallMessage: "", taskCreateMessage: "", toolNames: [],
    };
    expect(await useAgentsStore.getState().createTrigger(empty)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/recon_bot/triggers") && method === "POST") {
        return Promise.resolve(jsonResponse(200, triggerDto({ id: 10, interval_sec: 0, on_finding: false, on_task_create: true, interval_message: "", task_create_message: "新任务了" })));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().createTrigger({
      ...empty,
      onTaskCreate: true,
      taskCreateMessage: "新任务了",
    });
    expect(ok).toBe(true);
    const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/agents/recon_bot/triggers"));
    expect(post).toBeTruthy();
    expect(post![1]?.method).toBe("POST");
    expect(JSON.parse(String(post![1]?.body))).toMatchObject({ enabled: true, interval_sec: 0, on_task_create: true, task_create_message: "新任务了" });
    expect(useAgentsStore.getState().triggers.map((t) => t.id)).toEqual([9, 10]);
  });

  it("updateTrigger:PATCH /api/triggers/{id}(无 agent 前缀)并同步本地", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/triggers/9") && method === "PATCH") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const cur = useAgentsStore.getState().triggers[0]!;
    const ok = await useAgentsStore.getState().updateTrigger(9, {
      enabled: true,
      intervalSec: 900,
      onFinding: false,
      onGoalMet: false,
      onTaskTimeout: false,
      onToolCall: false,
      onTaskCreate: false,
      intervalMessage: "15 分钟一次",
      findingMessage: "",
      goalMessage: "",
      taskTimeoutMessage: "",
      toolCallMessage: "",
      taskCreateMessage: "",
      toolNames: [],
    });
    expect(ok).toBe(true);
    const patch = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/triggers/9"));
    expect(patch).toBeTruthy();
    expect(patch![1]?.method).toBe("PATCH");
    expect(String(patch![0])).not.toContain("/api/agents"); // PATCH 走全局 /api/triggers/{id}
    expect(JSON.parse(String(patch![1]?.body))).toMatchObject({ enabled: true, interval_sec: 900, interval_message: "15 分钟一次", on_finding: false });
    expect(useAgentsStore.getState().triggers[0]?.intervalSec).toBe(900);
    expect(cur.id).toBe(9);
  });

  it("toggleTrigger:PATCH 翻转 enabled 且保留其余字段", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/triggers/9") && method === "PATCH") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const t = useAgentsStore.getState().triggers[0]!;
    const ok = await useAgentsStore.getState().toggleTrigger(t);
    expect(ok).toBe(true);
    const patch = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/triggers/9"));
    expect(JSON.parse(String(patch![1]?.body))).toMatchObject({
      enabled: false,
      interval_sec: 300,
      on_finding: true,
      interval_message: "继续巡检",
      finding_message: "分析新发现",
    });
    expect(useAgentsStore.getState().triggers[0]?.enabled).toBe(false);
  });

  it("saveTriggerBehavior:PUT /config 只带触发策略字段并本地同步", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/recon_bot/config") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().saveTriggerBehavior({ triggerRunMode: "parallel", triggerMaxParallel: 3 });
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/config"));
    expect(put).toBeTruthy();
    expect(JSON.parse(String(put![1]?.body))).toEqual({ trigger_run_mode: "parallel", trigger_max_parallel: 3 });
    expect(useAgentsStore.getState().detail?.agent.triggerRunMode).toBe("parallel");
    expect(useAgentsStore.getState().detail?.agent.triggerMaxParallel).toBe(3);
    // 未上传的 merge_mode 保持原值(all)
    expect(useAgentsStore.getState().detail?.agent.triggerMergeMode).toBe("all");
  });

  it("deleteTrigger:DELETE /api/triggers/{id} 并移出本地", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/triggers/9") && method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: 9 }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useAgentsStore.getState().deleteTrigger(9);
    expect(ok).toBe(true);
    expect(useAgentsStore.getState().triggers).toHaveLength(0);
  });
});

describe("reset(过期响应守卫)", () => {
  it("清空列表/编辑器/草稿/触发器", async () => {
    mockEditorRoutes("planner");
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
  });
});
