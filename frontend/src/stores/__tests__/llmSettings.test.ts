import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase } from "../../lib/api";
import { useLlmSettingsStore } from "../useLlmSettingsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function profile(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `配置${id}`,
    format: "openai",
    base_url: "https://api.example.com/v1",
    model: "gpt-test",
    api_key_hint: "sk-***abc",
    streaming: true,
    is_default: id === "1",
    ...extra,
  };
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useLlmSettingsStore.setState({ profiles: [], loading: false, error: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useLlmSettingsStore.load", () => {
  it("拉取 profile 列表", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { profiles: [profile("1"), profile("2")] }));
    await useLlmSettingsStore.getState().load();
    const s = useLlmSettingsStore.getState();
    expect(s.profiles).toHaveLength(2);
    expect(s.profiles[0].id).toBe("1");
    expect(s.loading).toBe(false);
  });
});

describe("useLlmSettingsStore.save(表单校验)", () => {
  it("缺名称/模型 → 客户端拒绝且不发请求", async () => {
    const ok1 = await useLlmSettingsStore.getState().save({ name: "", format: "openai", model: "m", apiKey: "k" });
    expect(ok1).toBe(false);
    const ok2 = await useLlmSettingsStore.getState().save({ name: "n", format: "openai", model: "", apiKey: "k" });
    expect(ok2).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useLlmSettingsStore.getState().error).toBeTruthy();
  });

  it("新建缺 api_key → 客户端拒绝", async () => {
    const ok = await useLlmSettingsStore.getState().save({
      name: "n",
      format: "openai",
      model: "m",
      apiKey: "",
    });
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("编辑已有 key 的 profile 时 api_key 可留空", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const ok = await useLlmSettingsStore.getState().save({
      id: "3",
      name: "已有配置",
      format: "openai",
      model: "m",
      apiKey: "", // 留空 = 保留已存 key
      hasStoredKey: true,
    });
    expect(ok).toBe(true);
    const init = fetchMock.mock.calls[0][1];
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body.name).toBe("已有配置");
    expect(body.api_key).toBe("");
  });

  it("新建完整表单 → POST /api/llm/profiles 装配字段并重载列表", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const ok = await useLlmSettingsStore.getState().save({
      name: "主配置",
      format: "anthropic",
      model: "claude-x",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-live",
      streaming: false,
      ratePerSecond: 2,
    });
    expect(ok).toBe(true);
    const init = fetchMock.mock.calls[0][1];
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/profiles");
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      name: "主配置",
      format: "anthropic",
      model: "claude-x",
      base_url: "https://api.anthropic.com",
      api_key: "sk-live",
      streaming: false,
      rate_per_second: 2,
    });
    // 保存后重载列表(第二次 fetch)
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("useLlmSettingsStore.activate / remove", () => {
  it("activate → POST /api/llm/profiles/active {id}", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const ok = await useLlmSettingsStore.getState().activate("7");
    expect(ok).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/profiles/active");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ id: 7 });
  });

  it("remove → DELETE /api/llm/profiles/7", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const ok = await useLlmSettingsStore.getState().remove("7");
    expect(ok).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("DELETE");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/profiles/7");
  });
});

describe("useLlmSettingsStore.test", () => {
  it("POST /api/llm/test → 200 {ok:true} 才算成功;body 带 provider=format", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, reply: "hi" }));
    const ok = await useLlmSettingsStore.getState().test({
      name: "t",
      format: "openai-responses",
      model: "m",
      apiKey: "k",
    });
    expect(ok).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/llm/test");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    // 服务端 agent.ConfigFrom(req.Provider,…) 按 provider 选线协议;缺省会落
    // anthropic——openai 系配置必传 provider 才能测对端点。
    expect(body.provider).toBe("openai-responses");
  });

  it("真实契约:失败是 200 {ok:false,error:…} → 返回 false 且 error 带服务端消息", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: false, error: "provider init failed: bad key" }));
    const ok = await useLlmSettingsStore.getState().test({
      name: "t",
      format: "openai",
      model: "m",
      apiKey: "bad",
    });
    expect(ok).toBe(false);
    expect(useLlmSettingsStore.getState().error).toContain("provider init failed");
  });

  it("编辑已有 profile 时 body 带 profile_id(服务端据此回退已存 key)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, reply: "hi" }));
    await useLlmSettingsStore.getState().test({
      id: "5",
      name: "t",
      format: "openai",
      model: "m",
      apiKey: "",
      hasStoredKey: true,
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.profile_id).toBe(5);
  });
});
