// LLM 兜底 judge 测试(配置映射 / 保存回读 / 恢复内置提示词 / 用量映射与静默失败)+ fmtTokens。
// 契约与桩见 interceptTestUtils.ts 头注释。
import { describe, expect, it } from "vitest";
import { fmtTokens, type JudgeConfigView } from "../../intercept/interceptDomain";
import { useInterceptConfigStore } from "../../useInterceptConfigStore";
import {
  bodyOf,
  deferredResponse,
  fetchMock,
  JUDGE_DTO,
  jsonResponse,
  reqOf,
  setupInterceptStore,
  USAGE_DTO,
} from "./interceptTestUtils";

setupInterceptStore();

/** JUDGE_DTO 的 camelCase 视图(saveJudge 输入用)。 */
function judgeView(overrides: Partial<JudgeConfigView> = {}): JudgeConfigView {
  return {
    enabled: true,
    profileId: 5,
    prompt: "你是拦截审批裁判…",
    timeoutSeconds: 15,
    retryCount: 3,
    retryIntervalMs: 1000,
    failAction: "ask",
    askTimeoutSeconds: 300,
    askTimeoutAction: "deny",
    incompleteScriptAction: "model",
    confidenceThreshold: 0.55,
    ...overrides,
  };
}

describe("LLM 兜底 judge", () => {
  it("loadJudge 映射全字段(prompt 为服务端回填的生效模板)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/intercept/judge")) return Promise.resolve(jsonResponse(200, JUDGE_DTO));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useInterceptConfigStore.getState().loadJudge();
    expect(useInterceptConfigStore.getState().judge).toEqual(judgeView());
    expect(useInterceptConfigStore.getState().judgeLoading).toBe(false);
  });

  it("saveJudge:PUT snake_case 全字段,成功后回读生效配置", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/intercept/judge") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/intercept/judge")) {
        // 首次 GET 为保存前 load;保存后回读(prompt 仍为原值)
        return Promise.resolve(jsonResponse(200, JUDGE_DTO));
      }
      return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
    });
    await useInterceptConfigStore.getState().loadJudge();
    const before = fetchMock.mock.calls.length;
    const ok = await useInterceptConfigStore.getState().saveJudge(judgeView({ prompt: "自定义提示词" }));
    expect(ok).toBe(true);
    expect(reqOf(before)).toEqual({ method: "PUT", url: "http://x/api/intercept/judge" });
    expect(bodyOf(before)).toEqual({
      enabled: true,
      profile_id: 5,
      prompt: "自定义提示词",
      timeout_seconds: 15,
      retry_count: 3,
      retry_interval_ms: 1000,
      fail_action: "ask",
      ask_timeout_seconds: 300,
      ask_timeout_action: "deny",
      incomplete_script_action: "model",
      confidence_threshold: 0.55,
    });
    expect(reqOf(before + 1).method).toBe("GET"); // 回读
    expect(useInterceptConfigStore.getState().judgeSaving).toBe(false);
  });

  it("saveJudge 服务端校验错误落地", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(400, { error: "fail_action 必须是 allow、ask 或 deny" })));
    const ok = await useInterceptConfigStore.getState().saveJudge(
      judgeView({ failAction: "bogus" as JudgeConfigView["failAction"] }),
    );
    expect(ok).toBe(false);
    expect(useInterceptConfigStore.getState().judgeError).toBe("fail_action 必须是 allow、ask 或 deny");
  });

  it("restoreJudgePrompt:先 PUT 空 prompt 再 GET 回填内置模板", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/intercept/judge") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/intercept/judge")) {
        // 首次 GET(loadJudge)= 自定义提示词;保存后回读 = 服务端回填的内置模板全文
        const loaded = fetchMock.mock.calls.length === 1;
        return Promise.resolve(jsonResponse(200, { ...JUDGE_DTO, prompt: loaded ? "自定义提示词" : "内置模板全文…" }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
    });
    await useInterceptConfigStore.getState().loadJudge(); // 恢复操作基于当前已加载配置
    const ok = await useInterceptConfigStore.getState().restoreJudgePrompt({
      ...useInterceptConfigStore.getState().judge!,
      prompt: "自定义提示词",
    });
    expect(ok).toBe(true);
    expect(reqOf(1)).toEqual({ method: "PUT", url: "http://x/api/intercept/judge" });
    expect(bodyOf(1).prompt).toBe("");
    expect(reqOf(2).method).toBe("GET");
    expect(useInterceptConfigStore.getState().judge?.prompt).toBe("内置模板全文…");
  });

  it("连续两次 loadJudge:慢的旧响应被丢弃", async () => {
    const gate = deferredResponse();
    const queue: Promise<Response>[] = [gate.promise];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.endsWith("/api/intercept/judge")) return Promise.reject(new Error(`未匹配的请求: ${url}`));
      const next = queue.shift();
      if (next) return next;
      return Promise.resolve(jsonResponse(200, { ...JUDGE_DTO, enabled: true, profile_id: 5 }));
    });
    const stale = useInterceptConfigStore.getState().loadJudge();
    const fresh = useInterceptConfigStore.getState().loadJudge();
    await fresh;
    expect(useInterceptConfigStore.getState().judge?.enabled).toBe(true);
    expect(useInterceptConfigStore.getState().judgeLoading).toBe(false);

    gate.resolve(jsonResponse(200, { ...JUDGE_DTO, enabled: false }));
    await stale;
    expect(useInterceptConfigStore.getState().judge?.enabled).toBe(true); // 旧响应未覆盖
    expect(useInterceptConfigStore.getState().judgeError).toBeNull();
  });

  it("loadJudgeUsage:?days=30 映射 cumulative + daily(camelCase)", async () => {    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/intercept/judge/usage?days=30")) return Promise.resolve(jsonResponse(200, USAGE_DTO));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useInterceptConfigStore.getState().loadJudgeUsage();
    expect(useInterceptConfigStore.getState().usage).toEqual({
      calls: 12,
      inputTokens: 1234567,
      outputTokens: 2345,
      cacheReadTokens: 345,
      cacheWriteTokens: 456,
      daily: [
        { date: "2026-11-21", calls: 3, inputTokens: 1200, outputTokens: 300 },
        { date: "2026-11-22", calls: 5, inputTokens: 800, outputTokens: 120 },
      ],
    });
  });

  it("用量拉取失败静默(不影响配置编辑)", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "usage broken" })));
    await expect(useInterceptConfigStore.getState().loadJudgeUsage()).resolves.toBeUndefined();
    expect(useInterceptConfigStore.getState().usage).toBeNull();
    expect(useInterceptConfigStore.getState().judgeError).toBeNull();
  });
});

describe("fmtTokens", () => {
  it("token 数压缩展示", () => {
    expect(fmtTokens(0)).toBe("0");
    expect(fmtTokens(999)).toBe("999");
    expect(fmtTokens(1234)).toBe("1.2k");
    expect(fmtTokens(2_500_000)).toBe("2.5M");
  });
});
