// Agent store 测试 — 编辑器详情/prompt 分区/wrapup 分区(拆分自原 agents.test.ts)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go):
// - GET /api/agents/{key} → {agent,prompt,variables,versions,visibility,llm_profiles,
//   wrapup_prompt,wrapup_default,wrapup_max_turns,wrapup_max_turns_default,
//   task_timeout_wrapup_supported,task_timeout_wrapup_prompt,task_timeout_wrapup_default,
//   task_timeout_wrapup_max_turns,task_timeout_wrapup_max_turns_default}
// - PUT  /api/agents/{key}/prompt body {template,note} → {version};POST …/prompt/reset
// - POST …/prompt/preview body {template,sample} → {rendered,error?}(恒 200)
// - PUT  …/wrapup body {prompt,max_turns};POST …/wrapup/reset
// - PUT  …/wrapup/task-timeout;POST …/wrapup/task-timeout/reset(per-run 与任务级分端点!)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentsStore } from "../../useAgentsStore";
import type { AgentEditorDetail } from "../../useAgentsStore";
import { detailPayload, jsonResponse, listCalls, mockEditorRoutes } from "./agentsTestUtils";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useAgentsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("编辑器详情 openEditor", () => {
  it("GET /agents/{key} 映射详情 + 预填分区草稿 + 并行拉侧列表", async () => {
    mockEditorRoutes(fetchMock, "planner");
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
    expect(d.visibility).toEqual({ mcp: [1, 2], skill: ["nmap-guide"], mcpTools: {} });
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
    mockEditorRoutes(fetchMock, "planner");
    await useAgentsStore.getState().openEditor("planner");
    expect(listCalls(fetchMock).some((c) => c.includes("/triggers"))).toBe(false);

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
    mockEditorRoutes(fetchMock, "planner");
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
    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/prompt") && c[1]?.method === "PUT");
    expect(put).toBeTruthy();
    expect(JSON.parse(String(put![1]?.body))).toEqual({ template: "新模板 {{.Goal}}", note: "调整目标段" });
    const calls = listCalls(fetchMock);
    expect(calls[calls.length - 1]).toContain("/api/agents/planner"); // 保存后重拉详情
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
    mockEditorRoutes(fetchMock, "planner");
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
    expect(listCalls(fetchMock).some((c) => c.endsWith("/wrapup") && c.startsWith("PUT"))).toBe(false);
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
