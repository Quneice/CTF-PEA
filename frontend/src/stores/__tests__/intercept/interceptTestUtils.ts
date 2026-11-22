// 拦截规则配置域测试共享桩(T19 __tests__/agents/ 同款拆分):
// server 契约已逐一 grep 核实(server/server.go:1139-1163 路由注册 + server/intercept.go + server/asset_intercept.go):
// - GET    /api/intercept/rules              → {rules:[InterceptRule]}(priority DESC, id 排序)
// - POST   /api/intercept/rules              body {name,enabled,priority,match_target,match_type,pattern,
//                                             action,message,timeout_enabled,timeout_seconds,timeout_action} → rule
// - PUT    /api/intercept/rules/{id}         body 同上 → rule
// - DELETE /api/intercept/rules/{id}         → {deleted:id}
// - POST   /api/intercept/rules/{id}/toggle  body {enabled} → {ok,enabled}(独立路由,非 PUT body 开关)
// - GET    /api/intercept/judge              → JudgeConfig(prompt 为生效值:未设置时服务端回填内置模板全文)
// - PUT    /api/intercept/judge              body 同形;fail_action∈allow|ask|deny,ask_timeout_action∈allow|deny,
//                                             incomplete_script_action∈ask|model,confidence_threshold∈[0,1],
//                                             retry_count∈[0,20],retry_interval_ms∈[0,3600000](intercept.ValidateRetry)
// - GET    /api/intercept/judge/usage?days=30 → JudgeUsage{calls,input_tokens,output_tokens,cache_read_tokens,
//                                             cache_write_tokens,daily:[{date,calls,input_tokens,output_tokens}]}
// - GET    /api/intercept/tool-config        → {enabled_tools:[string]}
// - PUT    /api/intercept/tool-config        body {enabled_tools:[string]}(nil → 服务端归一为 [])
// - GET    /api/asset-intercept/rules        → {rules:[AssetInterceptRule]}(builtin DESC, id DESC;与全局规则异表异端点)
// - POST   /api/asset-intercept/rules        body {enabled,kind,pattern,note};kind∈exact_domain|exact_ip|exact_url|
//                                             fuzzy_domain|fuzzy_ip|fuzzy_url|cidr;pattern trim 后必填;
//                                             exact_ip/cidr 服务端格式校验,其余自由文本
// - PUT    /api/asset-intercept/rules/{id}   body 同上 → rule
// - DELETE /api/asset-intercept/rules/{id}   → {deleted:id}
// - POST   /api/asset-intercept/rules/{id}/toggle body {enabled} → {ok,enabled}
// snake_case → camelCase 一律在 store mapXxx 完成;组件只消费 camelCase。
import { afterEach, beforeEach, vi } from "vitest";
import { setApiBase } from "../../../lib/api";
import { useInterceptConfigStore } from "../../useInterceptConfigStore";

export const fetchMock = vi.fn<typeof fetch>();

/** 每个测试文件在顶层调用一次:stub fetch / 固定 baseURL / 复位 store。 */
export function setupInterceptStore(): void {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    setApiBase("http://x");
    useInterceptConfigStore.getState().reset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 可手动放行的挂起响应(过期响应守卫竞速用例)。 */
export function deferredResponse(): { promise: Promise<Response>; resolve: (r: Response) => void } {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** 第 N 次请求的 JSON body。 */
export function bodyOf(call: number): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls[call][1]?.body ?? "{}")) as Record<string, unknown>;
}

/** 第 N 次请求的 method + 路径。 */
export function reqOf(call: number): { method: string; url: string } {
  return {
    method: (fetchMock.mock.calls[call][1]?.method ?? "GET").toUpperCase(),
    url: String(fetchMock.mock.calls[call][0]),
  };
}

/** GET /api/intercept/rules 的行。 */
export function ruleDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 3,
    name: "禁止 rm -rf",
    enabled: true,
    priority: 10,
    match_target: "tool_input",
    match_type: "string",
    pattern: "rm -rf",
    action: "deny",
    message: "危险删除命令",
    timeout_enabled: true,
    timeout_seconds: 60,
    timeout_action: "deny",
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-21T10:00:00Z",
    ...overrides,
  };
}

/** GET /api/asset-intercept/rules 的行。 */
export function assetRuleDto(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    enabled: true,
    kind: "fuzzy_domain",
    pattern: ".gov.cn",
    note: "政府域名放行提示",
    builtin: false,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-21T10:00:00Z",
    ...overrides,
  };
}

/** GET /api/intercept/judge 的行。 */
export const JUDGE_DTO = {
  enabled: true,
  profile_id: 5,
  prompt: "你是拦截审批裁判…",
  timeout_seconds: 15,
  retry_count: 3,
  retry_interval_ms: 1000,
  fail_action: "ask",
  ask_timeout_seconds: 300,
  ask_timeout_action: "deny",
  incomplete_script_action: "model",
  confidence_threshold: 0.55,
};

/** GET /api/intercept/judge/usage?days=30 的行。 */
export const USAGE_DTO = {
  calls: 12,
  input_tokens: 1234567,
  output_tokens: 2345,
  cache_read_tokens: 345,
  cache_write_tokens: 456,
  daily: [
    { date: "2026-11-21", calls: 3, input_tokens: 1200, output_tokens: 300 },
    { date: "2026-11-22", calls: 5, input_tokens: 800, output_tokens: 120 },
  ],
};

/** 默认全局规则路由桩(列表可变,DELETE 生效;返回创建/更新的 rule)。 */
export function mockRuleRoutes(list: unknown[] = [ruleDto()]): void {
  let nextId = 100;
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.split("?")[0];
    if (path.endsWith("/api/intercept/rules") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { rules: list }));
    }
    if (path.endsWith("/api/intercept/rules") && method === "POST") {
      const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const row = ruleDto({ id: nextId++, ...b });
      list.push(row);
      return Promise.resolve(jsonResponse(200, row));
    }
    const m = path.match(/\/api\/intercept\/rules\/(\d+)(\/toggle)?$/);
    if (m) {
      const id = Number(m[1]);
      if (method === "DELETE") {
        const at = list.findIndex((r) => (r as { id?: number }).id === id);
        if (at >= 0) list.splice(at, 1);
        return Promise.resolve(jsonResponse(200, { deleted: id }));
      }
      if (method === "PUT") {
        const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return Promise.resolve(jsonResponse(200, ruleDto({ id, ...b })));
      }
      if (m[2] && method === "POST") {
        const b = JSON.parse(String(init?.body ?? "{}")) as { enabled?: boolean };
        return Promise.resolve(jsonResponse(200, { ok: true, enabled: b.enabled === true }));
      }
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

/** 默认资产规则路由桩(与全局规则完全异端点)。 */
export function mockAssetRoutes(list: unknown[] = [assetRuleDto()]): void {
  let nextId = 200;
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.split("?")[0];
    if (path.endsWith("/api/asset-intercept/rules") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { rules: list }));
    }
    if (path.endsWith("/api/asset-intercept/rules") && method === "POST") {
      const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const row = assetRuleDto({ id: nextId++, ...b });
      list.push(row);
      return Promise.resolve(jsonResponse(200, row));
    }
    const m = path.match(/\/api\/asset-intercept\/rules\/(\d+)(\/toggle)?$/);
    if (m) {
      const id = Number(m[1]);
      if (method === "DELETE") {
        const at = list.findIndex((r) => (r as { id?: number }).id === id);
        if (at >= 0) list.splice(at, 1);
        return Promise.resolve(jsonResponse(200, { deleted: id }));
      }
      if (method === "PUT") {
        const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return Promise.resolve(jsonResponse(200, assetRuleDto({ id, ...b })));
      }
      if (m[2] && method === "POST") {
        const b = JSON.parse(String(init?.body ?? "{}")) as { enabled?: boolean };
        return Promise.resolve(jsonResponse(200, { ok: true, enabled: b.enabled === true }));
      }
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}
