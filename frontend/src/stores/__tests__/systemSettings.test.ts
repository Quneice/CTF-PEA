// SystemSettings store 测试 — 系统设置域(大 settings JSON / 出口代理与探测 / 代理池 / 网络搜索 /
// python 解释器 / MCP 服务端与令牌)。
// server 契约(逐一 grep 核实:server/server.go:1010-1031/1083/1095-1098 路由 + server/server.go
// settingsPayload/putSettings + server/egress_probe.go + server/proxy_pool.go + server/mcp_server.go):
// - GET   /api/settings → 大 JSON(snake_case,键集见 settingsPayload);PUT /api/settings(指针字段
//   部分更新,只提交要改的键)→ 返回更新后全量 payload
// - POST  /api/settings/proxy/test body {global_proxy, probe_url?} → egressReport
//   {ok, capture, configured, agent_proxy, checks:[{key:direct|global, label, skipped?, result:
//   {ok, exit_ip?, latency_ms, error?, probes:[]}}], warnings}
// - GET   /api/settings/proxy-pool → {entries, active_id, active_proxy, switch_log, timed_enabled,
//   interval_seconds, on_failure, strategy, health_fail_threshold, health_cooldown_seconds,
//   health_check_interval_seconds}
// - POST  /api/settings/proxy-pool/import body {text} → {entries, active_id, switch_log, errors}
// - PUT   /api/settings/proxy-pool/{id} body {url?, name?, remark?, enabled?} → {entry}
// - DELETE /api/settings/proxy-pool/{id} → {ok};POST …/{id}/activate → {ok, active_id, active_proxy}
// - POST  …/{id}/test → {ok, result};POST …/test-all → {entries, active_id, switch_log}(带时延)
// - POST  /api/settings/web-search/test body {web_search_backend, web_search_proxy,
//   brave_search_api_key, tavily_search_api_key, deepseek_search_api_key} → {ok, count?/error?, backend}
// - POST  /api/settings/python/detect → {python_interpreter} | 404(未检测到)
// - GET/PUT /api/mcp-server/settings → {enabled, path, basic_auth_enabled, allowed_ips,
//   trusted_proxies, client_ip?}
// - GET   /api/mcp-server/tokens → {tokens};POST → 201 {token(明文只回一次), item};
//   POST /{id}/revoke → {ok};DELETE /{id} → {ok}
// 非目标(brief 裁剪):/api/settings/basic-auth 不接;更新卡为静态说明,不发任何 update 请求。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsBody, useSystemSettingsStore } from "../useSystemSettingsStore";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** GET /api/settings 的大 JSON(裁剪自 server settingsPayload 的真实键集)。 */
const SETTINGS = {
  traffic_capture: true,
  browser_screenshot_enabled: true,
  browser_screenshot_timestamp_enabled: false,
  opsec_enabled: false,
  agent_traffic_binding: true,
  task_intelligence_enabled: true,
  task_auto_title_enabled: true,
  chat_auto_title_enabled: false,
  credential_agent_enabled: true,
  credential_traffic_binding: true,
  llm_record: true,
  web_search_enabled: true,
  web_search_backend: "ddgs",
  brave_key_set: true,
  tavily_key_set: false,
  deepseek_search_key_set: false,
  web_search_proxy: "",
  global_proxy: "http://***@1.2.3.4:8080",
  show_egress_ip: false,
  egress_probe_url: "",
  python_interpreter: "",
  workers: 3,
  worker_pools: [],
  task_concurrency_enabled: true,
  task_concurrency_limit: 5,
  llm_pool_enabled: false,
  llm_pool_bind_fallback: false,
  constraints_inject_planner: true,
  constraints_inject_worker: true,
  noa_compaction: false,
  notify_enabled: true,
  notify_public_base_url: "",
  notify_digest_interval_min: 30,
};

/** POST /api/settings/proxy/test 的 egressReport。 */
const EGRESS_REPORT = {
  ok: true,
  capture: true,
  configured: "http://***@1.2.3.4:8080",
  agent_proxy: "http://***@1.2.3.4:8080",
  checks: [
    {
      key: "direct",
      label: "① 直连 IP（不经过代理）",
      path: "",
      result: { ok: true, exit_ip: "1.2.3.4", via: "direct", via_label: "直连", latency_ms: 120, probes: [] },
    },
    {
      key: "global",
      label: "② 经全局代理的出口 IP",
      path: "http://***@1.2.3.4:8080",
      result: { ok: true, exit_ip: "5.6.7.8", via: "http", via_label: "HTTP", latency_ms: 340, probes: [] },
    },
  ],
  warnings: [],
};

/** GET /api/settings/proxy-pool 的行。 */
function poolEntryDto(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    url: "http://***@1.2.3.4:8080",
    name: "机房 A",
    remark: "",
    enabled: true,
    egress_ip: "5.6.7.8",
    latency_ms: 340,
    last_error: "",
    consecutive_failures: 0,
    health: "healthy",
    ...overrides,
  };
}

const POOL = {
  entries: [poolEntryDto()],
  active_id: "p1",
  active_proxy: "http://***@1.2.3.4:8080",
  switch_log: [{ at: "2026-01-01T00:00:00Z", from: "", to: "http://***@1.2.3.4:8080", reason: "manual" }],
  timed_enabled: false,
  interval_seconds: 300,
  on_failure: true,
  strategy: "sequential",
  health_fail_threshold: 3,
  health_cooldown_seconds: 60,
  health_check_interval_seconds: 30,
};

/** GET /api/mcp-server/tokens 的行(db.APIToken JSON)。 */
function tokenDto(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 11,
    name: "外部 agent",
    token_prefix: "ctf_pentest_abcd",
    scopes: ["tasks"],
    company_ids: [1],
    max_active_tasks: 2,
    max_tasks_per_hour: 10,
    expires_at: "2027-01-01T00:00:00Z",
    last_used_at: null,
    revoked_at: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const MCP_SETTINGS = {
  enabled: false,
  path: "/mcp",
  basic_auth_enabled: false,
  allowed_ips: ["192.168.1.10"],
  trusted_proxies: [],
  client_ip: "127.0.0.1",
};

let pool = POOL;
let tokens: Record<string, unknown>[] = [tokenDto()];

/** 全套路由桩。 */
function wireRoutes(opts: { settings?: unknown; mcpSettings?: unknown } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url.endsWith("/api/settings") && method === "GET") {
      return Promise.resolve(jsonResponse(200, opts.settings ?? SETTINGS));
    }
    if (url.endsWith("/api/settings") && method === "PUT") {
      return Promise.resolve(jsonResponse(200, { ...SETTINGS, ...body }));
    }
    if (url.endsWith("/api/settings/proxy/test") && method === "POST") {
      return Promise.resolve(jsonResponse(200, EGRESS_REPORT));
    }
    if (url.endsWith("/api/settings/proxy-pool") && method === "GET") {
      return Promise.resolve(jsonResponse(200, pool));
    }
    if (url.endsWith("/api/settings/proxy-pool/import") && method === "POST") {
      pool = { ...pool, entries: [...pool.entries, poolEntryDto({ id: "p2", url: "socks5://***@5.6.7.8:1080", name: "", latency_ms: 0, health: "healthy" })] };
      return Promise.resolve(jsonResponse(200, { entries: pool.entries, active_id: pool.active_id, switch_log: pool.switch_log, errors: [{ line: 3, input: "http://bad", error: "第 3 行不是合法代理" }] }));
    }
    if (/\/api\/settings\/proxy-pool\/test-all$/.test(url) && method === "POST") {
      pool = { ...pool, entries: pool.entries.map((e) => ({ ...e, latency_ms: 250, egress_ip: "5.6.7.8" })) };
      return Promise.resolve(jsonResponse(200, { entries: pool.entries, active_id: pool.active_id, switch_log: pool.switch_log }));
    }
    if (/\/api\/settings\/proxy-pool\/p1\/activate$/.test(url) && method === "POST") {
      return Promise.resolve(jsonResponse(200, { ok: true, active_id: "p1", active_proxy: "http://***@1.2.3.4:8080" }));
    }
    if (/\/api\/settings\/proxy-pool\/p1\/test$/.test(url) && method === "POST") {
      return Promise.resolve(jsonResponse(200, { ok: true, result: { ok: true, exit_ip: "5.6.7.8", latency_ms: 210, probes: [] } }));
    }
    if (/\/api\/settings\/proxy-pool\/p1$/.test(url) && method === "PUT") {
      pool = { ...pool, entries: pool.entries.map((e) => (e.id === "p1" ? { ...e, ...body } : e)) };
      return Promise.resolve(jsonResponse(200, { entry: pool.entries[0] }));
    }
    if (/\/api\/settings\/proxy-pool\/p1$/.test(url) && method === "DELETE") {
      pool = { ...pool, entries: pool.entries.filter((e) => e.id !== "p1") };
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    if (url.endsWith("/api/settings/web-search/test") && method === "POST") {
      return Promise.resolve(jsonResponse(200, { ok: true, count: 3, backend: body?.web_search_backend ?? "ddgs" }));
    }
    if (url.endsWith("/api/settings/python/detect") && method === "POST") {
      return Promise.resolve(jsonResponse(200, { python_interpreter: "/usr/bin/python3" }));
    }
    if (url.endsWith("/api/mcp-server/settings") && method === "GET") {
      return Promise.resolve(jsonResponse(200, opts.mcpSettings ?? MCP_SETTINGS));
    }
    if (url.endsWith("/api/mcp-server/settings") && method === "PUT") {
      return Promise.resolve(jsonResponse(200, { ...(opts.mcpSettings ?? MCP_SETTINGS), ...body }));
    }
    if (url.endsWith("/api/mcp-server/tokens") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { tokens }));
    }
    if (url.endsWith("/api/mcp-server/tokens") && method === "POST") {
      const t = tokenDto({ id: 12, name: body?.name ?? "新令牌" });
      tokens = [...tokens, t];
      return Promise.resolve(jsonResponse(201, { token: "ctf_pentest_plaintext_once", item: t }));
    }
    if (/\/api\/mcp-server\/tokens\/11\/revoke$/.test(url) && method === "POST") {
      tokens = tokens.map((t) => (t.id === 11 ? { ...t, revoked_at: "2026-01-02T00:00:00Z" } : t));
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    if (/\/api\/mcp-server\/tokens\/11$/.test(url) && method === "DELETE") {
      tokens = tokens.filter((t) => t.id !== 11);
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  pool = POOL;
  tokens = [tokenDto()];
  useSystemSettingsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useSystemSettingsStore — 大 settings JSON", () => {
  it("load:GET /api/settings 映射 camelCase 视图", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().load();
    const s = useSystemSettingsStore.getState();
    expect(s.settings).toMatchObject({
      trafficCapture: true,
      browserScreenshotEnabled: true,
      agentTrafficBinding: true,
      taskIntelligenceEnabled: true,
      taskAutoTitleEnabled: true,
      chatAutoTitleEnabled: false,
      llmRecord: true,
      webSearchEnabled: true,
      webSearchBackend: "ddgs",
      braveKeySet: true,
      tavilyKeySet: false,
      globalProxy: "http://***@1.2.3.4:8080",
      showEgressIp: false,
      pythonInterpreter: "",
      workers: 3,
      taskConcurrencyEnabled: true,
      taskConcurrencyLimit: 5,
      constraintsInjectPlanner: true,
      noaCompaction: false,
      notifyEnabled: true,
      notifyDigestIntervalMin: 30,
    });
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("save:PUT 只提交改动键(snake_case),响应回填全量", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().load();
    fetchMock.mockClear();
    await useSystemSettingsStore.getState().save({ trafficCapture: false, workers: 4, taskConcurrencyLimit: 8 });

    const put = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/settings"));
    expect(put).toBeTruthy();
    const body = JSON.parse(String(put![1]?.body));
    expect(body).toEqual({ traffic_capture: false, workers: 4, task_concurrency_limit: 8 });
    expect(useSystemSettingsStore.getState().settings).toMatchObject({ trafficCapture: false, workers: 4, taskConcurrencyLimit: 8 });
  });

  it("settingsBody:camelCase → snake_case 白名单转换;未知键丢弃", () => {
    expect(settingsBody({ globalProxy: "http://p", showEgressIp: true, egressProbeUrl: "http://ip.example" })).toEqual({
      global_proxy: "http://p",
      show_egress_ip: true,
      egress_probe_url: "http://ip.example",
    });
    expect(settingsBody({})).toEqual({});
  });

  it("load 过期响应守卫:轮询 GET 在途时保存,旧快照落地不覆盖新值", async () => {
    let resolveStaleGet: ((r: Response) => void) | null = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/settings") && method === "GET") {
        return new Promise<Response>((resolve) => {
          resolveStaleGet = resolve; // 横幅轮询的 GET,挂起不回
        });
      }
      if (url.endsWith("/api/settings") && method === "PUT") {
        // 保存:PUT 返回落库后的全量(global_proxy 已改)
        return Promise.resolve(jsonResponse(200, { ...SETTINGS, global_proxy: "http://saved-after-save" }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
    });

    const polling = useSystemSettingsStore.getState().load(); // 轮询 GET 在途
    await Promise.resolve();
    await useSystemSettingsStore.getState().save({ globalProxy: "http://saved-after-save" }); // 保存落地
    resolveStaleGet!(jsonResponse(200, SETTINGS)); // 旧快照(保存前的值)后才返回
    await polling;

    const s = useSystemSettingsStore.getState();
    expect(s.settings?.globalProxy).toBe("http://saved-after-save"); // 未被旧 GET 回显覆盖
    expect(s.loading).toBe(false); // 被作废后 loading 也不悬挂
  });
});

describe("useSystemSettingsStore — 出口代理测试(egress-ip-banner 语义)", () => {
  it("testEgress:POST /api/settings/proxy/test,报告含直连/全局出口 IP", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().testEgress("http://user:pw@1.2.3.4:8080");

    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/settings/proxy/test"));
    expect(JSON.parse(String(call![1]?.body))).toEqual({ global_proxy: "http://user:pw@1.2.3.4:8080" });

    const s = useSystemSettingsStore.getState();
    expect(s.egressReport?.ok).toBe(true);
    expect(s.egressReport?.checks).toHaveLength(2);
    expect(s.egressReport?.checks[0]).toMatchObject({ key: "direct", result: { exitIp: "1.2.3.4", latencyMs: 120 } });
    expect(s.egressReport?.checks[1]).toMatchObject({ key: "global", result: { exitIp: "5.6.7.8", latencyMs: 340 } });
    expect(s.directExitIp()).toBe("1.2.3.4");
    expect(s.globalExitIp()).toBe("5.6.7.8");
  });

  it("testEgress 跳过项(skipped)出口 IP 为空", async () => {
    wireRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/settings/proxy/test")) {
        return Promise.resolve(
          jsonResponse(200, {
            ...EGRESS_REPORT,
            ok: false,
            checks: [{ ...EGRESS_REPORT.checks[0], result: { ...EGRESS_REPORT.checks[0].result } }, { key: "global", label: "②", path: "", skipped: true, skip_code: "no_proxy", result: { ok: false, latency_ms: 0, probes: [] } }],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useSystemSettingsStore.getState().testEgress("");
    expect(useSystemSettingsStore.getState().globalExitIp()).toBe("");
    expect(useSystemSettingsStore.getState().directExitIp()).toBe("1.2.3.4");
  });
});

describe("useSystemSettingsStore — 代理池", () => {
  it("loadPool:映射 entries/active/轮换与健康配置", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    const s = useSystemSettingsStore.getState();
    expect(s.pool?.entries).toHaveLength(1);
    expect(s.pool?.entries[0]).toMatchObject({ id: "p1", name: "机房 A", enabled: true, health: "healthy", latencyMs: 340, egressIp: "5.6.7.8" });
    expect(s.pool).toMatchObject({ activeId: "p1", timedEnabled: false, intervalSeconds: 300, onFailure: true, strategy: "sequential", healthFailThreshold: 3, healthCooldownSeconds: 60, healthCheckIntervalSeconds: 30 });
    expect(s.pool?.switchLog).toHaveLength(1);
  });

  it("importPool:POST text;errors 落状态;池刷新", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    await useSystemSettingsStore.getState().importPool("socks5://5.6.7.8:1080\nhttp://bad");
    const s = useSystemSettingsStore.getState();
    expect(s.pool?.entries).toHaveLength(2);
    expect(s.importErrors).toEqual([{ line: 3, input: "http://bad", error: "第 3 行不是合法代理" }]);
  });

  it("updatePoolEntry:PUT 指针字段并回写 entry", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    await useSystemSettingsStore.getState().updatePoolEntry("p1", { enabled: false });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/settings/proxy-pool/p1") && c[1]?.method === "PUT");
    expect(JSON.parse(String(call![1]?.body))).toEqual({ enabled: false });
    expect(useSystemSettingsStore.getState().pool?.entries[0].enabled).toBe(false);
  });

  it("deletePoolEntry:DELETE 后刷新,entry 移除", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    await useSystemSettingsStore.getState().deletePoolEntry("p1");
    expect(useSystemSettingsStore.getState().pool?.entries).toHaveLength(0);
  });

  it("testAllPool:test-all 返回 entries 带时延,回填池", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    await useSystemSettingsStore.getState().testAllPool();
    const entries = useSystemSettingsStore.getState().pool?.entries ?? [];
    expect(entries[0]).toMatchObject({ latencyMs: 250, egressIp: "5.6.7.8" });
  });

  it("testPoolEntry:单条测试返回 {ok, result}", async () => {
    wireRoutes();
    const r = await useSystemSettingsStore.getState().testPoolEntry("p1");
    expect(r).toMatchObject({ ok: true, exitIp: "5.6.7.8", latencyMs: 210 });
  });

  it("activatePoolEntry:激活后 activeId 更新", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadPool();
    await useSystemSettingsStore.getState().activatePoolEntry("p1");
    expect(useSystemSettingsStore.getState().pool?.activeId).toBe("p1");
  });
});

describe("useSystemSettingsStore — 网络搜索与 python", () => {
  it("testWebSearch:提交 backend/key 键(snake_case),结果落状态", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().testWebSearch({ backend: "tavily", tavilyKey: "tv-123" });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/settings/web-search/test"));
    expect(JSON.parse(String(call![1]?.body))).toEqual({ web_search_backend: "tavily", tavily_search_api_key: "tv-123" });
    expect(useSystemSettingsStore.getState().webSearchTest).toEqual({ ok: true, count: 3, backend: "tavily", error: null });
  });

  it("testWebSearch 失败变体:{ok:false, error}", async () => {
    wireRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith("/api/settings/web-search/test")
        ? Promise.resolve(jsonResponse(200, { ok: false, error: "搜索返回 0 条结果（可能被限流或代理不通）", backend: "ddgs" }))
        : Promise.reject(new TypeError("unexpected " + input)),
    );
    await useSystemSettingsStore.getState().testWebSearch({ backend: "ddgs" });
    expect(useSystemSettingsStore.getState().webSearchTest).toEqual({ ok: false, count: null, backend: "ddgs", error: "搜索返回 0 条结果（可能被限流或代理不通）" });
  });

  it("detectPython:成功回填 pythonInterpreter", async () => {
    wireRoutes({ settings: { ...SETTINGS, python_interpreter: "" } });
    await useSystemSettingsStore.getState().load();
    await useSystemSettingsStore.getState().detectPython();
    expect(useSystemSettingsStore.getState().settings?.pythonInterpreter).toBe("/usr/bin/python3");
  });

  it("detectPython:404 落 error,不静默", async () => {
    wireRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith("/api/settings/python/detect")
        ? Promise.resolve(jsonResponse(404, { error: "未检测到 python(python3/python 均不在 PATH)" }))
        : Promise.reject(new TypeError("unexpected " + input)),
    );
    await expect(useSystemSettingsStore.getState().detectPython()).rejects.toThrow("未检测到 python");
    expect(useSystemSettingsStore.getState().pythonError).toContain("未检测到 python");
  });
});

describe("useSystemSettingsStore — MCP 服务端与令牌", () => {
  it("loadMcp:设置 + 令牌一并拉取", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadMcp();
    const s = useSystemSettingsStore.getState();
    expect(s.mcpSettings).toMatchObject({ enabled: false, path: "/mcp", basicAuthEnabled: false, allowedIps: ["192.168.1.10"], clientIp: "127.0.0.1" });
    expect(s.mcpTokens).toHaveLength(1);
    expect(s.mcpTokens[0]).toMatchObject({ id: 11, name: "外部 agent", prefix: "ctf_pentest_abcd", revoked: false });
  });

  it("saveMcpSettings:PUT 开关并回填", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadMcp();
    await useSystemSettingsStore.getState().saveMcpSettings({ enabled: true });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/mcp-server/settings") && c[1]?.method === "PUT");
    expect(JSON.parse(String(call![1]?.body))).toEqual({ enabled: true });
    expect(useSystemSettingsStore.getState().mcpSettings?.enabled).toBe(true);
  });

  it("createMcpToken:201 明文只回一次;列表刷新;clearCreatedToken 后不可再取", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadMcp();
    const plaintext = await useSystemSettingsStore.getState().createMcpToken({ name: "外部 agent 2", scopes: ["tasks"], expiresInDays: 30 });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/mcp-server/tokens") && c[1]?.method === "POST");
    expect(JSON.parse(String(call![1]?.body))).toMatchObject({ name: "外部 agent 2", scopes: ["tasks"], expires_in_days: 30 });
    expect(plaintext).toBe("ctf_pentest_plaintext_once");
    expect(useSystemSettingsStore.getState().createdToken).toBe("ctf_pentest_plaintext_once");
    expect(useSystemSettingsStore.getState().mcpTokens).toHaveLength(2);
    useSystemSettingsStore.getState().clearCreatedToken();
    expect(useSystemSettingsStore.getState().createdToken).toBeNull();
  });

  it("revokeMcpToken / deleteMcpToken:状态与列表刷新", async () => {
    wireRoutes();
    await useSystemSettingsStore.getState().loadMcp();
    await useSystemSettingsStore.getState().revokeMcpToken(11);
    expect(useSystemSettingsStore.getState().mcpTokens[0].revoked).toBe(true);
    await useSystemSettingsStore.getState().deleteMcpToken(11);
    expect(useSystemSettingsStore.getState().mcpTokens).toHaveLength(0);
  });
});
