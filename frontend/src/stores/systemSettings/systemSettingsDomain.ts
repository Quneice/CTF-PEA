// stores/systemSettings/systemSettingsDomain.ts — 系统设置域的 snake_case 原始类型、
// camelCase 视图映射与 PUT body 白名单构造(组件只消费 camelCase;纯函数可直测)。
// 契约逐一 grep 核实:server/server.go settingsPayload/putSettings + egress_probe.go +
// proxy_pool.go + mcp_server.go;db/api_tokens.go(APIToken)。
import type { ProxyPoolEntry, ProxySwitchLog, SystemSettings, WorkerPool } from "../../lib/types";

// ---- 原始 payload(snake_case,GET /api/settings 键集=settingsPayload)----

export interface RawSettings {
  traffic_capture?: boolean;
  browser_screenshot_enabled?: boolean;
  browser_screenshot_timestamp_enabled?: boolean;
  opsec_enabled?: boolean;
  agent_traffic_binding?: boolean;
  task_intelligence_enabled?: boolean;
  task_auto_title_enabled?: boolean;
  chat_auto_title_enabled?: boolean;
  credential_agent_enabled?: boolean;
  credential_traffic_binding?: boolean;
  llm_record?: boolean;
  web_search_enabled?: boolean;
  web_search_backend?: string;
  brave_key_set?: boolean;
  tavily_key_set?: boolean;
  deepseek_search_key_set?: boolean;
  web_search_proxy?: string;
  global_proxy?: string;
  show_egress_ip?: boolean;
  egress_probe_url?: string;
  python_interpreter?: string;
  workers?: number;
  worker_pools?: { profile_id?: string; workers?: number }[];
  task_concurrency_enabled?: boolean;
  task_concurrency_limit?: number;
  llm_pool_enabled?: boolean;
  llm_pool_bind_fallback?: boolean;
  constraints_inject_planner?: boolean;
  constraints_inject_worker?: boolean;
  noa_compaction?: boolean;
  notify_enabled?: boolean;
  notify_public_base_url?: string;
  notify_digest_interval_min?: number;
}

/** snake_case → camelCase 系统设置视图(复用 lib/types 的 SystemSettings)。 */
export function mapSettings(raw: RawSettings): SystemSettings {
  return {
    trafficCapture: !!raw.traffic_capture,
    browserScreenshotEnabled: !!raw.browser_screenshot_enabled,
    browserScreenshotTimestampEnabled: !!raw.browser_screenshot_timestamp_enabled,
    opsecEnabled: !!raw.opsec_enabled,
    agentTrafficBinding: !!raw.agent_traffic_binding,
    taskIntelligenceEnabled: !!raw.task_intelligence_enabled,
    taskAutoTitleEnabled: !!raw.task_auto_title_enabled,
    chatAutoTitleEnabled: !!raw.chat_auto_title_enabled,
    credentialAgentEnabled: !!raw.credential_agent_enabled,
    credentialTrafficBinding: !!raw.credential_traffic_binding,
    llmRecord: !!raw.llm_record,
    webSearchEnabled: !!raw.web_search_enabled,
    webSearchBackend: raw.web_search_backend ?? "ddgs",
    braveKeySet: !!raw.brave_key_set,
    tavilyKeySet: !!raw.tavily_key_set,
    deepseekSearchKeySet: !!raw.deepseek_search_key_set,
    globalProxy: raw.global_proxy ?? "",
    showEgressIp: !!raw.show_egress_ip,
    egressProbeUrl: raw.egress_probe_url ?? "",
    pythonInterpreter: raw.python_interpreter ?? "",
    workers: raw.workers ?? 3,
    workerPools: (raw.worker_pools ?? []).map<WorkerPool>((p) => ({ profileId: p.profile_id ?? "", workers: p.workers ?? 1 })),
    taskConcurrencyEnabled: !!raw.task_concurrency_enabled,
    taskConcurrencyLimit: raw.task_concurrency_limit ?? 5,
    llmPoolEnabled: !!raw.llm_pool_enabled,
    llmPoolBindFallback: !!raw.llm_pool_bind_fallback,
    constraintsInjectPlanner: !!raw.constraints_inject_planner,
    constraintsInjectWorker: !!raw.constraints_inject_worker,
    noaCompaction: !!raw.noa_compaction,
    notifyEnabled: !!raw.notify_enabled,
    notifyPublicBaseUrl: raw.notify_public_base_url ?? "",
    notifyDigestIntervalMin: raw.notify_digest_interval_min ?? 30,
  };
}

// ---- PUT body 白名单(camelCase → snake_case;只提交要改的键,secret 键只写不读)----

const BODY_KEYS: Partial<Record<keyof SystemSettings, string>> = {
  trafficCapture: "traffic_capture",
  browserScreenshotEnabled: "browser_screenshot_enabled",
  browserScreenshotTimestampEnabled: "browser_screenshot_timestamp_enabled",
  opsecEnabled: "opsec_enabled",
  agentTrafficBinding: "agent_traffic_binding",
  taskIntelligenceEnabled: "task_intelligence_enabled",
  taskAutoTitleEnabled: "task_auto_title_enabled",
  chatAutoTitleEnabled: "chat_auto_title_enabled",
  credentialAgentEnabled: "credential_agent_enabled",
  credentialTrafficBinding: "credential_traffic_binding",
  llmRecord: "llm_record",
  webSearchEnabled: "web_search_enabled",
  webSearchBackend: "web_search_backend",
  braveSearchApiKey: "brave_search_api_key",
  tavilySearchApiKey: "tavily_search_api_key",
  deepseekSearchApiKey: "deepseek_search_api_key",
  webSearchProxy: "web_search_proxy",
  globalProxy: "global_proxy",
  showEgressIp: "show_egress_ip",
  egressProbeUrl: "egress_probe_url",
  pythonInterpreter: "python_interpreter",
  workers: "workers",
  taskConcurrencyEnabled: "task_concurrency_enabled",
  taskConcurrencyLimit: "task_concurrency_limit",
  llmPoolEnabled: "llm_pool_enabled",
  llmPoolBindFallback: "llm_pool_bind_fallback",
  constraintsInjectPlanner: "constraints_inject_planner",
  constraintsInjectWorker: "constraints_inject_worker",
  noaCompaction: "noa_compaction",
  notifyEnabled: "notify_enabled",
  notifyPublicBaseUrl: "notify_public_base_url",
  notifyDigestIntervalMin: "notify_digest_interval_min",
};

/** 部分 patch → PUT body(白名单键;undefined 值跳过 → 「只提交要改的键」契约)。 */
export function settingsBody(patch: Partial<SystemSettings>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [key, snake] of Object.entries(BODY_KEYS) as [keyof SystemSettings, string][]) {
    const value = (patch as Record<string, unknown>)[key as string];
    if (value !== undefined) body[snake] = value;
  }
  return body;
}

// ---- 出口探测报告(POST /api/settings/proxy/test 响应)----

export interface EgressProbeAttempt {
  url: string;
  ok: boolean;
  ip?: string;
  latencyMs: number;
  error?: string;
}

export interface EgressProbeResult {
  ok: boolean;
  exitIp: string;
  via: string;
  viaLabel: string;
  latencyMs: number;
  error?: string;
  probes: EgressProbeAttempt[];
}

export interface EgressCheck {
  key: string; // direct | global
  label: string;
  path: string;
  skipped: boolean;
  skipReason?: string;
  skipCode?: string;
  result: EgressProbeResult;
}

export interface EgressReport {
  ok: boolean;
  capture: boolean;
  configured: string;
  agentProxy: string;
  checks: EgressCheck[];
  warnings: string[];
}

export function mapEgressReport(raw: Record<string, unknown> | null): EgressReport {
  const checksRaw = Array.isArray(raw?.checks) ? (raw!.checks as Record<string, unknown>[]) : [];
  return {
    ok: !!raw?.ok,
    capture: !!raw?.capture,
    configured: typeof raw?.configured === "string" ? raw!.configured : "",
    agentProxy: typeof raw?.agent_proxy === "string" ? raw!.agent_proxy : "",
    warnings: Array.isArray(raw?.warnings) ? (raw!.warnings as string[]) : [],
    checks: checksRaw.map((c) => ({
      key: typeof c.key === "string" ? c.key : "",
      label: typeof c.label === "string" ? c.label : "",
      path: typeof c.path === "string" ? c.path : "",
      skipped: !!c.skipped,
      skipReason: typeof c.skip_reason === "string" ? c.skip_reason : undefined,
      skipCode: typeof c.skip_code === "string" ? c.skip_code : undefined,
      result: mapProbeResult(c.result as Record<string, unknown> | undefined),
    })),
  };
}

function mapProbeResult(raw: Record<string, unknown> | undefined): EgressProbeResult {
  const probes = Array.isArray(raw?.probes) ? (raw!.probes as Record<string, unknown>[]) : [];
  return {
    ok: !!raw?.ok,
    exitIp: typeof raw?.exit_ip === "string" ? raw!.exit_ip : "",
    via: typeof raw?.via === "string" ? raw!.via : "",
    viaLabel: typeof raw?.via_label === "string" ? raw!.via_label : "",
    latencyMs: typeof raw?.latency_ms === "number" ? raw!.latency_ms : 0,
    error: typeof raw?.error === "string" ? raw!.error : undefined,
    probes: probes.map((p) => ({
      url: typeof p.url === "string" ? p.url : "",
      ok: !!p.ok,
      ip: typeof p.ip === "string" ? p.ip : undefined,
      latencyMs: typeof p.latency_ms === "number" ? p.latency_ms : 0,
      error: typeof p.error === "string" ? p.error : undefined,
    })),
  };
}

// ---- 代理池(GET /api/settings/proxy-pool)----

export interface ProxyPoolView {
  entries: ProxyPoolEntry[];
  activeId: string;
  activeProxy: string;
  switchLog: ProxySwitchLog[];
  timedEnabled: boolean;
  intervalSeconds: number;
  onFailure: boolean;
  strategy: "sequential" | "random";
  healthFailThreshold: number;
  healthCooldownSeconds: number;
  healthCheckIntervalSeconds: number;
}

export function mapPoolEntry(raw: Record<string, unknown>): ProxyPoolEntry {
  return {
    id: typeof raw.id === "string" ? raw.id : "",
    url: typeof raw.url === "string" ? raw.url : "",
    name: typeof raw.name === "string" ? raw.name : undefined,
    remark: typeof raw.remark === "string" ? raw.remark : undefined,
    enabled: !!raw.enabled,
    egressIp: typeof raw.egress_ip === "string" ? raw.egress_ip : undefined,
    latencyMs: typeof raw.latency_ms === "number" ? raw.latency_ms : undefined,
    lastError: typeof raw.last_error === "string" ? raw.last_error : undefined,
    lastCheckedAt: typeof raw.last_checked_at === "string" ? raw.last_checked_at : undefined,
    consecutiveFailures: typeof raw.consecutive_failures === "number" ? raw.consecutive_failures : 0,
    health: typeof raw.health === "string" ? raw.health : "",
  };
}

export function mapPool(raw: Record<string, unknown>): ProxyPoolView {
  const entries = Array.isArray(raw.entries) ? (raw.entries as Record<string, unknown>[]) : [];
  const switchLog = Array.isArray(raw.switch_log) ? (raw.switch_log as Record<string, unknown>[]) : [];
  return {
    entries: entries.map(mapPoolEntry),
    activeId: typeof raw.active_id === "string" ? raw.active_id : "",
    activeProxy: typeof raw.active_proxy === "string" ? raw.active_proxy : "",
    switchLog: switchLog.map((l) => ({
      at: typeof l.at === "string" ? l.at : "",
      from: typeof l.from === "string" ? l.from : "",
      to: typeof l.to === "string" ? l.to : "",
      reason: typeof l.reason === "string" ? l.reason : "",
    })),
    timedEnabled: !!raw.timed_enabled,
    intervalSeconds: typeof raw.interval_seconds === "number" ? raw.interval_seconds : 300,
    onFailure: !!raw.on_failure,
    strategy: raw.strategy === "random" ? "random" : "sequential",
    healthFailThreshold: typeof raw.health_fail_threshold === "number" ? raw.health_fail_threshold : 3,
    healthCooldownSeconds: typeof raw.health_cooldown_seconds === "number" ? raw.health_cooldown_seconds : 60,
    healthCheckIntervalSeconds: typeof raw.health_check_interval_seconds === "number" ? raw.health_check_interval_seconds : 30,
  };
}

export interface ProxyImportError {
  line: number;
  input: string;
  error: string;
}

// ---- MCP 服务端(GET /api/mcp-server/settings + /tokens)----

export interface McpServerSettingsView {
  enabled: boolean;
  path: string;
  basicAuthEnabled: boolean;
  allowedIps: string[];
  trustedProxies: string[];
  clientIp?: string;
}

export function mapMcpSettings(raw: Record<string, unknown>): McpServerSettingsView {
  return {
    enabled: !!raw.enabled,
    path: typeof raw.path === "string" ? raw.path : "/mcp",
    basicAuthEnabled: !!raw.basic_auth_enabled,
    allowedIps: Array.isArray(raw.allowed_ips) ? (raw.allowed_ips as string[]) : [],
    trustedProxies: Array.isArray(raw.trusted_proxies) ? (raw.trusted_proxies as string[]) : [],
    clientIp: typeof raw.client_ip === "string" ? raw.client_ip : undefined,
  };
}

export interface McpServerTokenView {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  companyIds: number[];
  maxActiveTasks: number;
  maxTasksPerHour: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revoked: boolean;
  createdAt: string;
}

export function mapMcpToken(raw: Record<string, unknown>): McpServerTokenView {
  return {
    id: typeof raw.id === "number" ? raw.id : 0,
    name: typeof raw.name === "string" ? raw.name : "",
    prefix: typeof raw.token_prefix === "string" ? raw.token_prefix : "",
    scopes: Array.isArray(raw.scopes) ? (raw.scopes as string[]) : [],
    companyIds: Array.isArray(raw.company_ids) ? (raw.company_ids as number[]) : [],
    maxActiveTasks: typeof raw.max_active_tasks === "number" ? raw.max_active_tasks : 0,
    maxTasksPerHour: typeof raw.max_tasks_per_hour === "number" ? raw.max_tasks_per_hour : 0,
    expiresAt: typeof raw.expires_at === "string" ? raw.expires_at : null,
    lastUsedAt: typeof raw.last_used_at === "string" ? raw.last_used_at : null,
    revoked: raw.revoked_at != null,
    createdAt: typeof raw.created_at === "string" ? raw.created_at : "",
  };
}

export interface McpTokenDraft {
  name: string;
  scopes: string[];
  companyIds?: number[];
  maxActiveTasks?: number;
  maxTasksPerHour?: number;
  expiresInDays?: number;
}

export function mcpTokenBody(draft: McpTokenDraft): Record<string, unknown> {
  return {
    name: draft.name,
    scopes: draft.scopes,
    company_ids: draft.companyIds ?? [],
    max_active_tasks: draft.maxActiveTasks ?? 0,
    max_tasks_per_hour: draft.maxTasksPerHour ?? 0,
    expires_in_days: draft.expiresInDays ?? 0,
  };
}

/** 出口 IP 文案:探测行的展示值(跳过/失败/空 → 空串)。 */
export function exitIpOf(report: EgressReport | null, key: string): string {
  const check = report?.checks.find((c) => c.key === key);
  if (!check || check.skipped || !check.result.ok) return "";
  return check.result.exitIp;
}
