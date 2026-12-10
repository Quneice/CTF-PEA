// Notify store 测试 — 通知渠道配置域(meta/渠道 CRUD/测试发送/全局设置/投递记录与重试)。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/notify_api.go + server/server.go putSettings):
// - GET   /api/notify/meta → {kinds:[{kind,default_rate_per_min,secret_keys}],enabled,public_base_url,
//                            digest_interval_min,defaults:{digest_interval_min},stats:{channels,channels_on,
//                            pending,failed,sent_today,backlog_age_ms}}
// - GET   /api/notify/channels → {channels:[notifyChannelDTO]}(config 凭据字段为 "__masked__[:…尾6位]" 掩码;
//           filter 为 notify.Filter(snake_case);secret_keys 告知哪些字段是凭据)
// - POST  /api/notify/channels body {name,kind,mode,enabled,config,filter,rate_per_min} → {id}
// - PATCH /api/notify/channels/{id} 同 body(指针字段);掩码值原样回传 = 保留库中原值
// - DELETE /api/notify/channels/{id} → {ok}
// - POST  /api/notify/channels/{id}/test → {ok,latency_ms}(同步直发测试消息;502 = 渠道原始错误)
// - GET   /api/notify/deliveries?channel_id&state&page&page_size → {deliveries,total,page,page_size}
// - POST  /api/notify/deliveries/{id}/retry → {ok}(失败投递重新入队)
// - PUT   /api/settings body 含 notify_enabled / notify_public_base_url / notify_digest_interval_min
// - 渠道字段表(components/notify/ChannelFields.tsx):前端持有各 kind 的字段定义,
//   secret 渲染密码框由 meta.kinds[].secret_keys 驱动 —— 「meta 驱动动态字段」即此两层。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { buildConfig, buildFilter, CHANNEL_FIELDS, emptyForm, parseIDs, parseKV, parseKeywords } from "../notify/notifyFields";
import { useNotifyStore } from "../useNotifyStore";

const BASE = "http://127.0.0.1:18787";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

const META = {
  kinds: [
    { kind: "dingtalk", default_rate_per_min: 20, secret_keys: ["webhook", "secret"] },
    { kind: "webhook", default_rate_per_min: 0, secret_keys: ["url", "headers"] },
    { kind: "email", default_rate_per_min: 60, secret_keys: ["password"] },
  ],
  enabled: true,
  public_base_url: "https://ctf-pentest.example.com",
  digest_interval_min: 30,
  defaults: { digest_interval_min: 30 },
  stats: { channels: 3, channels_on: 2, pending: 4, failed: 1, sent_today: 12, backlog_age_ms: 610000 },
};

/** GET /api/notify/channels 的行(钉钉,凭据已掩码)。 */
function channelDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    name: "安全群",
    kind: "dingtalk",
    enabled: true,
    mode: "realtime",
    config: { webhook: "__masked__:…ab12cd", secret: "__masked__" },
    filter: { min_severity: "high", task_ids: [1, 2], asset_ids: [], vulnclass_include: ["SQL", "RCE"], vulnclass_exclude: [], on_status_change: true },
    rate_per_min: 20,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-21T10:00:00Z",
    secret_keys: ["webhook", "secret"],
    ...overrides,
  };
}

/** GET /api/notify/deliveries 的行。 */
function deliveryDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 91,
    finding_id: "42",
    event_kind: "finding_created",
    channel_id: 11,
    channel_name: "安全群",
    channel_kind: "dingtalk",
    state: "failed",
    attempts: 3,
    last_error: "502 bad gateway",
    batch_id: 7,
    created_at: "2026-11-22T09:00:00Z",
    sent_at: null,
    next_attempt_at: "2026-11-22T10:00:00Z",
    title: "SQL 注入",
    severity: "high",
    ...overrides,
  };
}

/** 全套路由桩:meta/channels/deliveries/settings(渠道列表可变,DELETE 生效)。 */
function mockBaseRoutes(channels: unknown[] = [channelDto()]) {
  const list = [...channels];
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/notify/meta")) return Promise.resolve(jsonResponse(200, META));
    if (url.endsWith("/api/notify/channels") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { channels: list }));
    }
    if (url.endsWith("/api/notify/channels") && method === "POST") {
      return Promise.resolve(jsonResponse(200, { id: 12 }));
    }
    if (/\/api\/notify\/channels\/\d+\/test$/.test(url)) {
      return Promise.resolve(jsonResponse(200, { ok: true, latency_ms: 321 }));
    }
    if (/\/api\/notify\/channels\/\d+$/.test(url) && method === "DELETE") {
      const id = Number(url.split("/").pop());
      const at = list.findIndex((c) => (c as { id?: number }).id === id);
      if (at >= 0) list.splice(at, 1);
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    if (/\/api\/notify\/channels\/\d+$/.test(url) && method === "PATCH") {
      return Promise.resolve(jsonResponse(200, { id: Number(url.split("/").pop()) }));
    }
    if (url.includes("/api/notify/deliveries") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { deliveries: [deliveryDto()], total: 1, page: 1, page_size: 50 }));
    }
    if (/\/api\/notify\/deliveries\/\d+\/retry$/.test(url)) {
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    if (url.endsWith("/api/settings") && method === "PUT") {
      return Promise.resolve(jsonResponse(200, { ok: true }));
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

function callsByUrl(substr: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(substr));
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useNotifyStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("纯函数(字段表/解析/构造)", () => {
  it("CHANNEL_FIELDS:六类渠道各有字段表,secret 框由 meta secret_keys 决定而非字段表", () => {
    for (const k of ["dingtalk", "feishu", "wecom", "webhook", "telegram", "email"]) {
      expect(CHANNEL_FIELDS[k].length).toBeGreaterThan(0);
    }
    // webhook 的 method 是 select;headers 是 kv;body_template 是 textarea
    const defs = Object.fromEntries(CHANNEL_FIELDS.webhook.map((d) => [d.key, d.kind]));
    expect(defs).toEqual({ url: "text", method: "select", headers: "kv", body_template: "textarea" });
    // email 的 to 是 list、tls 是 switch、port 是 number
    const email = Object.fromEntries(CHANNEL_FIELDS.email.map((d) => [d.key, d.kind]));
    expect(email).toEqual({ host: "text", port: "number", username: "text", password: "password", from: "text", to: "list", tls: "switch" });
  });

  it("parseKV/parseIDs/parseKeywords:宽松解析(kv 逐行 =,ids 逗号/空白,keywords 行/逗号)", () => {
    expect(parseKV("A=1\n\nB=x=y")).toEqual({ A: "1", B: "x=y" });
    expect(parseIDs("1, 2 3,abc,0")).toEqual([1, 2, 3]);
    expect(parseKeywords("SQL\n盲注, XSS")).toEqual(["SQL", "盲注", "XSS"]);
  });

  it("buildConfig:掩码值原样回传;空串清空;number→数字;switch→布尔;kv→对象;list→数组", () => {
    const form = {
      ...emptyForm("email"),
      config: { host: "smtp.example.com", port: "587", password: "__masked__:…ab12cd", to: "a@x.com, b@y.com", tls: true, username: "" },
    };
    expect(buildConfig(form)).toEqual({
      host: "smtp.example.com",
      port: 587,
      username: "",
      password: "__masked__:…ab12cd",
      from: "",
      to: ["a@x.com", "b@y.com"],
      tls: true,
    });
  });

  it("buildFilter:文本字段 → snake_case filter;门槛空串不设", () => {
    const form = { ...emptyForm("dingtalk"), minSeverity: "high", includeText: "SQL\nRCE", excludeText: "", taskIDsText: "1, 2", assetIDsText: "", onStatusChange: true };
    expect(buildFilter(form)).toEqual({
      min_severity: "high",
      vulnclass_include: ["SQL", "RCE"],
      vulnclass_exclude: [],
      task_ids: [1, 2],
      asset_ids: [],
      on_status_change: true,
    });
    expect(buildFilter(emptyForm("dingtalk")).min_severity).toBe("");
  });
});

describe("load(meta + channels)", () => {
  it("meta 映射(kinds/stats camelCase)+ 渠道映射(掩码 config 原样保留)", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    const s = useNotifyStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.meta).toMatchObject({
      enabled: true,
      publicBaseUrl: "https://ctf-pentest.example.com",
      digestIntervalMin: 30,
      defaultDigestMin: 30,
    });
    expect(s.meta?.kinds[0]).toEqual({ kind: "dingtalk", defaultRatePerMin: 20, secretKeys: ["webhook", "secret"] });
    expect(s.meta?.stats).toEqual({ channels: 3, channelsOn: 2, pending: 4, failed: 1, sentToday: 12, backlogAgeMs: 610000 });
    expect(s.channels).toHaveLength(1);
    expect(s.channels[0]).toMatchObject({
      id: 11,
      name: "安全群",
      kind: "dingtalk",
      ratePerMin: 20,
      secretKeys: ["webhook", "secret"],
      config: { webhook: "__masked__:…ab12cd", secret: "__masked__" },
    });
    expect(s.channels[0].filter).toEqual({ minSeverity: "high", taskIds: [1, 2], assetIds: [], vulnclassInclude: ["SQL", "RCE"], vulnclassExclude: [], onStatusChange: true });
  });

  it("meta 失败 → error 落地", async () => {
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/notify/meta")) return Promise.resolve(jsonResponse(500, { error: "库挂了" }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useNotifyStore.getState().load();
    expect(useNotifyStore.getState().error).toContain("库挂了");
    expect(useNotifyStore.getState().loading).toBe(false);
  });
});

describe("草稿(渠道类型切换字段集 meta 驱动)", () => {
  it("openDraft(null):kind 取 meta 首个类型;字段集 = 该类型的字段表", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    useNotifyStore.getState().openDraft(null);
    const d = useNotifyStore.getState().draft!;
    expect(d.kind).toBe("dingtalk");
    expect(d.mode).toBe("realtime");
    expect(d.enabled).toBe(true);
    // dingtalk 字段表:webhook + secret
    expect(CHANNEL_FIELDS[d.kind].map((f) => f.key)).toEqual(["webhook", "secret"]);
    // secret 框判定由 meta 驱动
    expect(useNotifyStore.getState().secretKeysFor(d.kind)).toEqual(["webhook", "secret"]);
  });

  it("setDraftKind 切换类型:config 整套重置,字段集跟着换(webhook/dingtalk 字段数不同)", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    useNotifyStore.getState().openDraft(null);
    useNotifyStore.getState().setDraft({ name: "自定义", config: { webhook: "https://oapi.dingtalk.com/robot/send?access_token=x" } });
    useNotifyStore.getState().setDraftKind("webhook");
    const s = useNotifyStore.getState();
    expect(s.draft!.kind).toBe("webhook");
    expect(s.draft!.config).toEqual({}); // 换类型 = 换一套凭据,旧 config 不能合并
    expect(CHANNEL_FIELDS[s.draft!.kind].map((f) => f.key)).toEqual(["url", "method", "headers", "body_template"]);
    expect(s.draft!.name).toBe("自定义"); // 名称保留
  });

  it("openDraft(channel):编辑回填 —— filter 转文本、config(含掩码)原样进表单、rate 转字符串", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    const ch = useNotifyStore.getState().channels[0];
    useNotifyStore.getState().openDraft(ch);
    const d = useNotifyStore.getState().draft!;
    expect(d).toMatchObject({
      name: "安全群",
      kind: "dingtalk",
      mode: "realtime",
      enabled: true,
      ratePerMin: "20",
      minSeverity: "high",
      includeText: "SQL\nRCE",
      excludeText: "",
      taskIDsText: "1,2",
      assetIDsText: "",
      onStatusChange: true,
      config: { webhook: "__masked__:…ab12cd", secret: "__masked__" },
    });
    expect(d.id).toBe(11);
  });
});

describe("saveDraft(新建/编辑)", () => {
  it("新建:POST 完整 body(config 按字段表构造、filter snake_case、rate 数字)", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    useNotifyStore.getState().openDraft(null);
    useNotifyStore.getState().setDraft({ name: " 转发器 ", kind: "webhook", mode: "digest", ratePerMin: "0", config: { url: "https://x/hook", method: "PUT", headers: "Authorization=Bearer t\nX-A=a", body_template: '{"t":"{{.Title}}"}' }, minSeverity: "critical", taskIDsText: "3" });
    const ok = await useNotifyStore.getState().saveDraft();
    expect(ok).toBe(true);
    const posts = callsByUrl("/api/notify/channels").filter((c) => (c[1]?.method ?? "GET") === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({
      name: "转发器",
      kind: "webhook",
      mode: "digest",
      enabled: true,
      config: { url: "https://x/hook", method: "PUT", headers: { Authorization: "Bearer t", "X-A": "a" }, body_template: '{"t":"{{.Title}}"}' },
      filter: { min_severity: "critical", vulnclass_include: [], vulnclass_exclude: [], task_ids: [3], asset_ids: [], on_status_change: false },
      rate_per_min: 0,
    });
    // 保存后重拉列表
    expect(useNotifyStore.getState().channels.length).toBeGreaterThan(0);
    expect(useNotifyStore.getState().draft).toBeNull();
  });

  it("新建:名称为空报错不发请求;rate 空串 = 不带该键(server 用类型默认)", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    useNotifyStore.getState().openDraft(null);
    useNotifyStore.getState().setDraft({ name: "  " });
    const bad = await useNotifyStore.getState().saveDraft();
    expect(bad).toBe(false);
    expect(useNotifyStore.getState().error).toContain("名称");

    useNotifyStore.getState().setDraft({ name: "n", ratePerMin: "" });
    await useNotifyStore.getState().saveDraft();
    const body = JSON.parse(String(callsByUrl("/api/notify/channels").filter((c) => (c[1]?.method ?? "GET") === "POST")[0][1]?.body));
    expect(body.rate_per_min).toBeUndefined();
  });

  it("编辑:PATCH /api/notify/channels/{id};掩码值原样回传(= 保留库中原值),新值覆盖", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    const ch = useNotifyStore.getState().channels[0];
    useNotifyStore.getState().openDraft(ch);
    // 改 secret 为新值、webhook 掩码不动
    useNotifyStore.getState().setDraftConfig("secret", "new-secret");
    const ok = await useNotifyStore.getState().saveDraft();
    expect(ok).toBe(true);
    const patches = callsByUrl("/api/notify/channels/11").filter((c) => (c[1]?.method ?? "GET") === "PATCH");
    expect(patches).toHaveLength(1);
    const body = JSON.parse(String(patches[0][1]?.body));
    expect(body.config.webhook).toBe("__masked__:…ab12cd");
    expect(body.config.secret).toBe("new-secret");
    expect(useNotifyStore.getState().draft).toBeNull();
  });

  it("deleteChannel / toggleChannelEnabled:DELETE 与仅 enabled 的 PATCH", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    // 开关:仅提交 enabled 的 PATCH
    const toggled = await useNotifyStore.getState().toggleChannelEnabled(useNotifyStore.getState().channels[0]);
    expect(toggled).toBe(true);
    const patch = callsByUrl("/api/notify/channels/11").find((c) => (c[1]?.method ?? "GET") === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ enabled: false });
    // 删除:DELETE 后重拉,渠道消失
    const ok = await useNotifyStore.getState().deleteChannel(11);
    expect(ok).toBe(true);
    expect(callsByUrl("/api/notify/channels/11").some((c) => (c[1]?.method ?? "GET") === "DELETE")).toBe(true);
    expect(useNotifyStore.getState().channels).toHaveLength(0);
  });
});

describe("testChannel(测试发送)", () => {
  it("testChannel:POST /api/notify/channels/{id}/test → 返回 latency;失败 error 落地", async () => {
    mockBaseRoutes();
    const ms = await useNotifyStore.getState().testChannel(11);
    expect(ms).toBe(321);
    expect(callsByUrl("/api/notify/channels/11/test")).toHaveLength(1);

    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (/\/test$/.test(url)) return Promise.resolve(jsonResponse(502, { error: "dial tcp: connection refused" }));
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    const bad = await useNotifyStore.getState().testChannel(11);
    expect(bad).toBeNull();
    expect(useNotifyStore.getState().error).toContain("connection refused");
  });
});

describe("saveGlobals(全局设置 PUT /api/settings)", () => {
  it("开关 + 回链地址 + 汇总周期 → notify_* 键;meta 本地同步", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    const ok = await useNotifyStore.getState().saveGlobals({ enabled: false, publicBaseUrl: " https://pub.example.com ", digestMin: 60 });
    expect(ok).toBe(true);
    const puts = callsByUrl("/api/settings").filter((c) => (c[1]?.method ?? "GET") === "PUT");
    expect(JSON.parse(String(puts[0][1]?.body))).toEqual({
      notify_enabled: false,
      notify_public_base_url: "https://pub.example.com",
      notify_digest_interval_min: 60,
    });
    expect(useNotifyStore.getState().meta).toMatchObject({ enabled: false, publicBaseUrl: "https://pub.example.com", digestIntervalMin: 60 });
  });

  it("只传部分键;digestMin 非正数不带该键", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().load();
    await useNotifyStore.getState().saveGlobals({ publicBaseUrl: "https://p.example.com", digestMin: 0 });
    expect(JSON.parse(String(callsByUrl("/api/settings").filter((c) => (c[1]?.method ?? "GET") === "PUT")[0][1]?.body))).toEqual({
      notify_public_base_url: "https://p.example.com",
    });
  });
});

describe("投递记录(loadDeliveries / setDeliveriesQuery / retryDelivery)", () => {
  it("loadDeliveries:GET 带 channel_id/state/page/page_size → 行映射 + total", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().loadDeliveries({ channelId: 11, state: "failed", page: 2 });
    const s = useNotifyStore.getState();
    expect(s.deliveriesQuery).toEqual({ channelId: 11, state: "failed", page: 2 });
    const url = String(callsByUrl("/api/notify/deliveries")[0][0]);
    expect(url).toContain("channel_id=11");
    expect(url).toContain("state=failed");
    expect(url).toContain("page=2");
    expect(url).toContain("page_size=50");
    expect(s.deliveries).toHaveLength(1);
    expect(s.deliveries[0]).toMatchObject({
      id: 91,
      findingId: "42",
      eventKind: "finding_created",
      channelId: 11,
      channelName: "安全群",
      state: "failed",
      attempts: 3,
      lastError: "502 bad gateway",
      batchId: 7,
      title: "SQL 注入",
      severity: "high",
      sentAt: undefined,
      nextAttemptAt: "2026-11-22T10:00:00Z",
    });
    expect(s.deliveriesTotal).toBe(1);
    expect(s.deliveriesLoading).toBe(false);
  });

  it("setDeliveriesQuery:合并 patch 并重拉(page 变更保留其它条件)", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().loadDeliveries({ channelId: 11, state: "failed", page: 1 });
    fetchMock.mockClear();
    await useNotifyStore.getState().setDeliveriesQuery({ page: 3 });
    const url = String(callsByUrl("/api/notify/deliveries")[0][0]);
    expect(url).toContain("channel_id=11");
    expect(url).toContain("page=3");
    // 清空筛选:value=null → 不带参数
    await useNotifyStore.getState().setDeliveriesQuery({ channelId: null, state: "", page: 1 });
    const deliveryCalls = callsByUrl("/api/notify/deliveries").filter((c) => (c[1]?.method ?? "GET") === "GET");
    const url2 = String(deliveryCalls[deliveryCalls.length - 1]?.[0]);
    expect(url2).not.toContain("channel_id");
    expect(url2).not.toContain("state=");
  });

  it("retryDelivery:POST /api/notify/deliveries/{id}/retry → 重拉投递列表", async () => {
    mockBaseRoutes();
    await useNotifyStore.getState().loadDeliveries();
    fetchMock.mockClear();
    const ok = await useNotifyStore.getState().retryDelivery(91);
    expect(ok).toBe(true);
    expect(callsByUrl("/api/notify/deliveries/91/retry")).toHaveLength(1);
    expect(callsByUrl("/api/notify/deliveries").filter((c) => (c[1]?.method ?? "GET") === "GET")).toHaveLength(1); // 重拉
    expect(useNotifyStore.getState().retryingId).toBeNull();
  });

  it("retryDelivery 失败 → error 落地返回 false", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (/\/retry$/.test(url)) return Promise.resolve(jsonResponse(400, { error: "该投递不在可重试状态" }));
      if (url.includes("/api/notify/deliveries") && !/\/retry$/.test(url)) {
        return Promise.resolve(jsonResponse(200, { deliveries: [], total: 0, page: 1, page_size: 50 }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    const ok = await useNotifyStore.getState().retryDelivery(91);
    expect(ok).toBe(false);
    expect(useNotifyStore.getState().error).toContain("可重试");
  });
});
