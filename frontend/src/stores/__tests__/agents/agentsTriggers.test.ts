// Agent store 测试 — 触发器域(拆分自原 agents.test.ts)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/triggers.go):
// - GET  /api/agents/{key}/triggers → {triggers};POST /api/agents/{key}/triggers(创建,仅自定义)
// - PATCH /api/triggers/{id}、DELETE /api/triggers/{id}(无 agent key 前缀!)
// - validateTrigger:至少一种条件(定时/发现 finding/目标达成/任务超时/工具调用/任务创建),
//   on_tool_call 须非空工具集;触发策略走 PUT /config(只带触发字段,server 存量回填)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { triggerBody, useAgentsStore, validateTriggerDraft } from "../../useAgentsStore";
import type { TriggerDraft } from "../../useAgentsStore";
import type { AgentTrigger } from "../../../lib/types";
import {
  customAgentDto,
  detailPayload,
  emptyDraftFixture,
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

describe("触发器(自定义 agent CRUD)", () => {
  beforeEach(async () => {
    const detail = detailPayload({ agent: customAgentDto() });
    mockEditorRoutes(fetchMock, "recon_bot", detail, [triggerDto()]);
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
    const empty: TriggerDraft = { ...emptyDraftFixture };
    expect(validateTriggerDraft(empty)).toContain("触发条件");
    expect(validateTriggerDraft({ ...empty, onToolCall: true })).toContain("工具");
    expect(validateTriggerDraft({ ...empty, intervalSec: 60 })).toBe("");
    expect(validateTriggerDraft({ ...empty, onToolCall: true, toolNames: ["bash"] })).toBe("");
  });

  it("createTrigger:校验失败不发请求;通过后 POST /agents/{key}/triggers 并入列表", async () => {
    const empty: TriggerDraft = { ...emptyDraftFixture };
    expect(await useAgentsStore.getState().createTrigger(empty)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/agents/recon_bot/triggers") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            200,
            triggerDto({ id: 10, interval_sec: 0, on_finding: false, on_task_create: true, interval_message: "", task_create_message: "新任务了" }),
          ),
        );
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
    expect(JSON.parse(String(post![1]?.body))).toMatchObject({
      enabled: true,
      interval_sec: 0,
      on_task_create: true,
      task_create_message: "新任务了",
    });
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
    expect(JSON.parse(String(patch![1]?.body))).toMatchObject({
      enabled: true,
      interval_sec: 900,
      interval_message: "15 分钟一次",
      on_finding: false,
    });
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
