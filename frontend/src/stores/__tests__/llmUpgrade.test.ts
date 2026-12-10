// Task 24:LLM 设置页吸收升级 store 契约测试(Phase 1 既有 llmSettings.test.ts 断言全部保留)。
// server 契约已逐一 grep 核实:
// - GET  /api/llm → {configured,provider,model,base_url,proxy,key_set,rate_per_second,
//                    rate_per_minute,context_window_k,thinking_type,reasoning_effort}
//   (server/server.go:1538 getLLM — key 永不下发,只回 key_set)
// - POST /api/llm(server.go:1557 setLLM)body {provider,model,base_url,proxy,api_key,
//   rate_per_second,rate_per_minute,context_window_k,…};api_key 留空 = 保留已存 key,
//   两者皆空 → 400 "api_key required";成功返回 getLLM 同形 payload
// - POST /api/llm/test(server.go:1616)→ 200 {ok,error?,latency_ms?,model?,reply?}
//   (失败也是 200,以 body.ok 为准;api_key 留空回退全局已存 key)
// - POST /api/llm/models(server_mgmt.go:2011)body {provider,base_url,api_key,proxy}
//   → 200 {ok,models?,error?}(拉不到模型列表也是 200)
// - GET  /api/llm/pool(server_mgmt.go:1976 llmPoolStatus)→ {enabled,bind_fallback,chain:[
//   {profile_id,name,model,format,priority,active,excluded,state,fails,trips,
//    cooldown_secs,last_error?,last_at?}]}(llmpool.go LLMPoolMemberStatus)
// - POST /api/llm/pool/reset(llmpool.go 注释 + server_mgmt.go:1985)body {id};0/缺省 = 全部
//   → 返回刷新后的 pool status(注意:没有 POST /api/llm/pool,池开关走 PUT /api/settings)
// - GET/POST /api/llm/retry-policy(server_mgmt.go:1863/1874)→ 五层 RetryRule
//   {connect,empty,stream,breaker,intent} × {attempts,interval_ms}(db/llmretry.go)
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setApiBase } from "../../lib/api";
import LlmSettingsPage from "../../pages/LlmSettingsPage";
import { useLlmSettingsStore } from "../useLlmSettingsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useLlmSettingsStore.setState({
    profiles: [],
    loading: false,
    error: null,
    direct: null,
    directError: null,
    directSaving: false,
    pool: null,
    poolLoading: false,
    poolError: null,
    retryPolicy: null,
    retryError: null,
    retrySaving: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function poolStatus() {
  return {
    enabled: true,
    bind_fallback: false,
    chain: [
      {
        profile_id: "1",
        name: "主配置",
        model: "gpt-test",
        format: "openai",
        priority: 10,
        active: true,
        excluded: false,
        state: "ok",
        fails: 0,
        trips: 0,
        cooldown_secs: 0,
      },
      {
        profile_id: "2",
        name: "备用配置",
        model: "claude-x",
        format: "anthropic",
        priority: 5,
        active: false,
        excluded: false,
        state: "tripped",
        fails: 3,
        trips: 1,
        cooldown_secs: 42,
        last_error: "429 too many requests",
        last_at: "2026-11-22T10:00:00Z",
      },
      {
        profile_id: "3",
        name: "judge 专用",
        model: "judge-m",
        format: "jev",
        priority: 0,
        active: false,
        excluded: true,
        state: "ok",
        fails: 0,
        trips: 0,
        cooldown_secs: 0,
      },
    ],
  };
}

describe("直连供应商配置(GET/POST /api/llm)", () => {
  it("loadDirect → GET /api/llm 映射 camelCase,key 永不落地只有 keySet", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        configured: true,
        provider: "openai",
        model: "gpt-test",
        base_url: "https://api.example.com/v1",
        proxy: "http://127.0.0.1:8080",
        key_set: true,
        rate_per_second: 2,
        rate_per_minute: 120,
        context_window_k: 200,
        thinking_type: "enabled",
        reasoning_effort: "high",
      }),
    );
    await useLlmSettingsStore.getState().loadDirect();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm");
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined(); // GET
    const d = useLlmSettingsStore.getState().direct;
    expect(d).toEqual({
      configured: true,
      provider: "openai",
      model: "gpt-test",
      baseUrl: "https://api.example.com/v1",
      proxy: "http://127.0.0.1:8080",
      keySet: true,
      ratePerSecond: 2,
      ratePerMinute: 120,
      contextWindowK: 200,
      thinkingType: "enabled",
      reasoningEffort: "high",
    });
    expect(JSON.stringify(d)).not.toContain("api_key");
  });

  it("saveDirect → POST /api/llm 装配 snake_case body,成功后以响应回填 direct", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { configured: true, provider: "anthropic", model: "claude-x", key_set: true }),
    );
    const ok = await useLlmSettingsStore.getState().saveDirect({
      provider: "anthropic",
      model: "claude-x",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-live",
      ratePerSecond: 3,
    });
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      provider: "anthropic",
      model: "claude-x",
      base_url: "https://api.anthropic.com",
      proxy: "",
      api_key: "sk-live",
      rate_per_second: 3,
    });
    // setLLM 成功返回 getLLM 同形 payload → 直接回填,不再多发一次 GET
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(useLlmSettingsStore.getState().direct?.provider).toBe("anthropic");
  });

  it("saveDirect 客户端校验:缺 provider/model 拒绝;无 key 且无已存 key 拒绝;已存 key 时可留空", async () => {
    const s = useLlmSettingsStore.getState();
    expect(await s.saveDirect({ provider: "", model: "m", apiKey: "k" })).toBe(false);
    expect(await s.saveDirect({ provider: "openai", model: "", apiKey: "k" })).toBe(false);
    expect(await s.saveDirect({ provider: "openai", model: "m", apiKey: "" })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    // 已存 key(keySet)时留空 = 保留 → 放行
    fetchMock.mockResolvedValue(jsonResponse(200, { configured: true, provider: "openai", model: "m", key_set: true }));
    expect(await s.saveDirect({ provider: "openai", model: "m", apiKey: "", hasStoredKey: true })).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.api_key).toBe("");
  });

  it("saveDirect 服务端 400 → false 且 directError 带消息", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "api_key required" }));
    const ok = await useLlmSettingsStore.getState().saveDirect({ provider: "openai", model: "m", apiKey: "k" });
    expect(ok).toBe(false);
    expect(useLlmSettingsStore.getState().directError).toContain("api_key required");
  });
});

describe("直连测试与模型列表(POST /api/llm/test、POST /api/llm/models)", () => {
  it("testDirect → POST /api/llm/test,body 带 provider;200 {ok:true} 才算成功", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, latency_ms: 321, reply: "pong" }));
    const ok = await useLlmSettingsStore.getState().testDirect({
      provider: "openai",
      model: "gpt-test",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk",
    });
    expect(ok).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/test");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.provider).toBe("openai");
    expect(body.model).toBe("gpt-test");
  });

  it("testDirect 真实契约:失败也是 200 {ok:false,error} → false + directError", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: false, error: "未提供 API Key" }));
    const ok = await useLlmSettingsStore.getState().testDirect({ provider: "openai", model: "m", apiKey: "" });
    expect(ok).toBe(false);
    expect(useLlmSettingsStore.getState().directError).toContain("未提供 API Key");
  });

  it("fetchModels → POST /api/llm/models {provider,base_url,api_key} → {ok,models}", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, models: ["gpt-4o", "gpt-4o-mini"] }));
    const r = await useLlmSettingsStore.getState().fetchModels({
      provider: "openai",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk",
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/models");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({ provider: "openai", base_url: "https://api.example.com/v1", api_key: "sk", proxy: "" });
    expect(r.ok).toBe(true);
    expect(r.models).toEqual(["gpt-4o", "gpt-4o-mini"]);
  });

  it("fetchModels 拉取失败也是 200 {ok:false,error} → 原样透传给调用方", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: false, error: "401 invalid key" }));
    const r = await useLlmSettingsStore.getState().fetchModels({ provider: "anthropic", baseUrl: "", apiKey: "bad" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("401");
  });
});

describe("模型池(GET /api/llm/pool + POST /api/llm/pool/reset)", () => {
  it("loadPool → GET /api/llm/pool,chain 映射 camelCase(状态/冷却/排除)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, poolStatus()));
    await useLlmSettingsStore.getState().loadPool();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/pool");
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("reset");
    const p = useLlmSettingsStore.getState().pool;
    expect(p?.enabled).toBe(true);
    expect(p?.bindFallback).toBe(false);
    expect(p?.chain).toHaveLength(3);
    expect(p?.chain[0]).toMatchObject({ profileId: "1", active: true, excluded: false, state: "ok" });
    expect(p?.chain[1]).toMatchObject({
      profileId: "2",
      state: "tripped",
      cooldownSecs: 42,
      lastError: "429 too many requests",
      lastAt: "2026-11-22T10:00:00Z",
    });
    expect(p?.chain[2]).toMatchObject({ profileId: "3", excluded: true });
  });

  it("resetPool('2') → POST /api/llm/pool/reset body {id:2},响应回填 pool", async () => {
    const refreshed = poolStatus();
    refreshed.chain[1].state = "ok";
    refreshed.chain[1].cooldown_secs = 0;
    fetchMock.mockResolvedValue(jsonResponse(200, refreshed));
    const ok = await useLlmSettingsStore.getState().resetPool("2");
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/pool/reset");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ id: 2 });
    expect(useLlmSettingsStore.getState().pool?.chain[1].state).toBe("ok");
  });

  it("resetPool() 不带 id → body {id:0}(服务端语义:清全部熔断)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, poolStatus()));
    await useLlmSettingsStore.getState().resetPool();
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ id: 0 });
  });
});

describe("重试策略(GET/POST /api/llm/retry-policy)", () => {
  const policy = {
    connect: { attempts: 3, interval_ms: 0 },
    empty: { attempts: 2, interval_ms: 500 },
    stream: { attempts: 0, interval_ms: 0 },
    breaker: { attempts: -1, interval_ms: 0 },
    intent: { attempts: 2, interval_ms: 3000 },
  };

  it("loadRetryPolicy → GET,五层映射 intervalMs", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, policy));
    await useLlmSettingsStore.getState().loadRetryPolicy();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/retry-policy");
    const p = useLlmSettingsStore.getState().retryPolicy;
    expect(p?.connect).toEqual({ attempts: 3, intervalMs: 0 });
    expect(p?.empty).toEqual({ attempts: 2, intervalMs: 500 });
    expect(p?.stream).toEqual({ attempts: 0, intervalMs: 0 });
    expect(p?.breaker).toEqual({ attempts: -1, intervalMs: 0 });
    expect(p?.intent).toEqual({ attempts: 2, intervalMs: 3000 });
  });

  it("saveRetryPolicy → POST 五层 snake_case body,响应(服务端 clamp 后)回填", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        ...policy,
        connect: { attempts: 3, interval_ms: 0 },
      }),
    );
    const ok = await useLlmSettingsStore.getState().saveRetryPolicy({
      connect: { attempts: 3, intervalMs: 0 },
      empty: { attempts: 2, intervalMs: 500 },
      stream: { attempts: 0, intervalMs: 0 },
      breaker: { attempts: -1, intervalMs: 0 },
      intent: { attempts: 2, intervalMs: 3000 },
    });
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(policy);
    expect(useLlmSettingsStore.getState().retryPolicy?.connect.attempts).toBe(3);
  });

  it("saveRetryPolicy 失败 → false + retryError", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "bad json" }));
    const ok = await useLlmSettingsStore
      .getState()
      .saveRetryPolicy({ connect: { attempts: 0, intervalMs: 0 }, empty: { attempts: 0, intervalMs: 0 }, stream: { attempts: 0, intervalMs: 0 }, breaker: { attempts: 0, intervalMs: 0 }, intent: { attempts: 0, intervalMs: 0 } });
    expect(ok).toBe(false);
    expect(useLlmSettingsStore.getState().retryError).toContain("bad json");
  });
});

describe("冒烟:LLM 页四分区齐(配置/直连/模型池/重试策略)", () => {
  it("页签切换:配置页含 profile 列表 + 直连卡;模型池/重试策略各自渲染", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/llm/profiles")) {
        return Promise.resolve(jsonResponse(200, { profiles: [] }));
      }
      if (url.endsWith("/api/llm") || url.includes("/api/llm?")) {
        return Promise.resolve(jsonResponse(200, { configured: false, provider: "openai", model: "" }));
      }
      if (url.includes("/api/settings")) {
        return Promise.resolve(jsonResponse(200, { llm_pool_enabled: false, llm_pool_bind_fallback: false }));
      }
      if (url.includes("/api/llm/pool")) {
        return Promise.resolve(jsonResponse(200, { enabled: false, bind_fallback: false, chain: [] }));
      }
      if (url.includes("/api/llm/retry-policy")) {
        return Promise.resolve(
          jsonResponse(200, {
            connect: { attempts: 0, interval_ms: 0 },
            empty: { attempts: 0, interval_ms: 0 },
            stream: { attempts: 0, interval_ms: 0 },
            breaker: { attempts: 0, interval_ms: 0 },
            intent: { attempts: 0, interval_ms: 0 },
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(createElement(LlmSettingsPage));
    // 「配置」页签:profile 空态 + 直连卡 + 任务链提示(降级落位说明)
    expect(await screen.findByText("还没有 LLM 配置。配置后引擎才能驱动任务与对话。")).toBeTruthy();
    expect(screen.getByText("直连供应商配置")).toBeTruthy();
    expect(screen.getByText("需要按任务定制模型链(失败降级顺序)时,在该任务的详情页「LLM 链」里配置;这里是全局配置。")).toBeTruthy();
    // 「模型池」页签
    fireEvent.click(screen.getByRole("tab", { name: "模型池" }));
    expect(screen.getByText("模型池(轮询 / 故障转移)")).toBeTruthy();
    // 「重试策略」页签
    fireEvent.click(screen.getByRole("tab", { name: "重试策略" }));
    expect(screen.getByText("重试策略(全局五层)")).toBeTruthy();
  });
});

describe("profile 池成员字段(priority/pool_exclude,轮询链顺位)", () => {
  it("load 映射 priority/pool_exclude(save 不带这些字段时 body 不含,Phase 1 断言不破)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        profiles: [
          {
            id: "1",
            name: "主",
            format: "openai",
            base_url: "",
            model: "m",
            api_key_hint: "",
            streaming: true,
            is_default: true,
            priority: 10,
            pool_exclude: false,
          },
        ],
      }),
    );
    await useLlmSettingsStore.getState().load();
    const p = useLlmSettingsStore.getState().profiles[0];
    expect(p.priority).toBe(10);
    expect(p.poolExclude).toBe(false);
  });

  it("save 带 priority/poolExclude → body 携带 snake_case 字段", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await useLlmSettingsStore.getState().save({
      name: "备",
      format: "openai",
      model: "m",
      apiKey: "k",
      priority: 7,
      poolExclude: true,
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.priority).toBe(7);
    expect(body.pool_exclude).toBe(true);
  });
});
