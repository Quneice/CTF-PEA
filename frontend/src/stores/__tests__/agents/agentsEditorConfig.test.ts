// Agent store 测试 — 高级配置/可见性/工具绑定/过期响应守卫(拆分自原 agents.test.ts,守卫为新增)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go):
// - PUT /api/agents/{key}/config(全字段可选;llm_profile_id 三态:缺省不动/null 解绑/数字绑定;
//   上游语义:mainagent/goals 不提交轮次/墙钟,goals 进一步裁掉 web_search/interactive_shell)
// - GET/PUT /api/agents/{key}/visibility body {mcp:number[],skill:string[]}(失败回滚)
// - PUT /api/tools/{key} body {description,schema,agents,enabled}(绑定翻转;失败回滚)
// 守卫(审查 Important-2):preview 与 loadTriggers 接编辑器 epoch——
// agent A 的响应在切到 agent B 后到达不落地(openEditor 递增序号)。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configBody, useAgentsStore } from "../../useAgentsStore";
import type { AgentConfigDraft } from "../../useAgentsStore";
import {
  customAgentDto,
  detailPayload,
  jsonResponse,
  mockEditorRoutes,
  triggerDto,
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
    mockEditorRoutes(fetchMock, "planner");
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
    mockEditorRoutes(fetchMock, "planner");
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
    expect(useAgentsStore.getState().detail?.visibility).toEqual({
      mcp: [1],
      skill: ["nmap-guide", "new-skill"],
      mcpTools: {},
    });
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
    mockEditorRoutes(fetchMock, "planner");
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

describe("过期响应守卫(编辑器 epoch)", () => {
  it("previewPrompt:A 的预览响应在切到 B 后到达不落地", async () => {
    mockEditorRoutes(fetchMock, "planner");
    await useAgentsStore.getState().openEditor("planner");
    // 预览请求挂起
    let resolvePreview: (r: Response) => void = () => {};
    fetchMock.mockClear();
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
      resolvePreview = resolve;
    }));
    const pending = useAgentsStore.getState().previewPrompt();
    expect(useAgentsStore.getState().previewing).toBe(true);
    // 切到 B(openEditor 递增 epoch;清挂起预览态)
    mockEditorRoutes(fetchMock, "recon_bot", detailPayload({ agent: customAgentDto() }), [triggerDto()]);
    await useAgentsStore.getState().openEditor("recon_bot");
    expect(useAgentsStore.getState().previewing).toBe(false);
    expect(useAgentsStore.getState().editorKey).toBe("recon_bot");
    // A 的预览响应后到 → 丢弃,不污染 B 的编辑器
    resolvePreview(jsonResponse(200, { rendered: "A 的渲染结果" }));
    await pending;
    const s = useAgentsStore.getState();
    expect(s.preview).toBeNull();
    expect(s.previewing).toBe(false);
  });

  it("loadTriggers:A 的触发器响应在切到 B 后不覆盖 B 列表", async () => {
    mockEditorRoutes(fetchMock, "recon_bot", detailPayload({ agent: customAgentDto() }), [triggerDto()]);
    await useAgentsStore.getState().openEditor("recon_bot");
    expect(useAgentsStore.getState().triggers.map((t) => t.id)).toEqual([9]);
    // 再次 loadTriggers(A) 且挂起
    let resolveTriggers: (r: Response) => void = () => {};
    fetchMock.mockClear();
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
      resolveTriggers = resolve;
    }));
    const pending = useAgentsStore.getState().loadTriggers();
    expect(useAgentsStore.getState().triggersLoading).toBe(true);
    // 切到内置 agent B(不拉触发器,列表为空)
    mockEditorRoutes(fetchMock, "planner");
    await useAgentsStore.getState().openEditor("planner");
    expect(useAgentsStore.getState().triggers).toHaveLength(0);
    // A 的触发器响应后到 → 丢弃
    resolveTriggers(jsonResponse(200, { triggers: [triggerDto({ id: 11 })] }));
    await pending;
    const s = useAgentsStore.getState();
    expect(s.triggers).toHaveLength(0);
    expect(s.triggersLoading).toBe(false);
  });
});
