// stores/__tests__/agents/agentsTestUtils.ts — agents store 测试共享夹具与 fetch 路由桩。
// 拆分自原 agents.test.ts;server 契约注释见各测试文件头部。
import { vi } from "vitest";

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 列表 DTO(server AgentDTO snake_case;id 为数字串)。 */
export function agentDto(overrides: Record<string, unknown> = {}) {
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
export function customAgentDto(overrides: Record<string, unknown> = {}) {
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
export function detailPayload(overrides: Record<string, unknown> = {}) {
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

export function triggerDto(overrides: Record<string, unknown> = {}) {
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

/** 编辑器全套端点路由(详情/侧列表/设置/触发器),可按 agentKey/详情/触发器定制。 */
export function mockEditorRoutes(
  fetchMock: ReturnType<typeof vi.fn>,
  agentKey: string,
  detail: ReturnType<typeof detailPayload> = detailPayload(),
  triggers: unknown[] = [],
) {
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
          skills: [
            { name: "nmap-guide", description: "Nmap 使用指南", files: [], calls: 2, tasks: 1, usage_agents: ["worker"] },
          ],
        }),
      );
    }
    if (url.endsWith("/api/tools")) {
      return Promise.resolve(
        jsonResponse(200, {
          tools: [
            {
              key: "bash",
              system: true,
              description: "执行命令",
              agents: ["worker"],
              enabled: true,
              kind: "builtin",
              schema: { type: "object" },
            },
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

export function lastCall(fetchMock: ReturnType<typeof vi.fn>): { url: string; method: string; body: Record<string, unknown> } {
  const calls = fetchMock.mock.calls;
  const last = calls[calls.length - 1];
  return {
    url: String(last[0]),
    method: ((last[1]?.method as string) ?? "GET").toUpperCase(),
    body: last[1]?.body ? (JSON.parse(String(last[1].body)) as Record<string, unknown>) : {},
  };
}

export function listCalls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((c) => `${(c[1]?.method as string) ?? "GET"} ${String(c[0])}`);
}

/** 共享的空触发器草稿(无条件,供校验用例覆写)。 */
export const emptyDraftFixture = {
  enabled: true,
  intervalSec: 0,
  onFinding: false,
  onGoalMet: false,
  onTaskTimeout: false,
  onToolCall: false,
  onTaskCreate: false,
  intervalMessage: "",
  findingMessage: "",
  goalMessage: "",
  taskTimeoutMessage: "",
  toolCallMessage: "",
  taskCreateMessage: "",
  toolNames: [],
};
