// stores/intercept/interceptDomain.ts — 拦截规则配置域模型层(从 useInterceptConfigStore 拆出的纯函数/类型/映射):
// - 全局拦截规则 / 资产级规则的 snake_case → camelCase 映射与请求体构造
// - judge(兜底审批 LLM)配置映射与请求体构造
// - 规则/资产规则草稿的客户端预校验(镜像 server validateInterceptRuleReq / validateAssetInterceptRuleReq;
//   regex 仅 JS 预览警示不拦截,Go RE2 最终由服务端判定)
// - 工具拦截范围勾选分组(SDK 执行/写入组硬编码对齐上游;DB 工具去重后按 内置/自定义 分组)
// server 契约见 stores/__tests__/intercept/interceptTestUtils.ts 头注释(已逐一 grep 核实)。
import type { AssetInterceptKind } from "../../lib/types";

// ---- 类型(camelCase 视图) ----

export type MatchTarget = "tool_name" | "tool_input";
export type MatchType = "string" | "regex";
export type RuleAction = "allow" | "deny" | "ask";
export type RuleTimeoutAction = "deny" | "allow";

/** 全局拦截规则(db.InterceptRule,GET /api/intercept/rules 行)。 */
export interface InterceptRule {
  id: number;
  name: string;
  enabled: boolean;
  priority: number;
  matchTarget: MatchTarget;
  matchType: MatchType;
  pattern: string;
  action: RuleAction;
  message: string;
  timeoutEnabled: boolean;
  timeoutSeconds: number;
  timeoutAction: RuleTimeoutAction;
  createdAt: string;
  updatedAt: string;
}

/** LLM 兜底审批配置(intercept.JudgeConfig;prompt 为服务端回填的生效模板全文)。 */
export interface JudgeConfigView {
  enabled: boolean;
  profileId: number; // 0 = 跟随激活/默认配置
  prompt: string;
  timeoutSeconds: number;
  retryCount: number; // 额外重试次数;0 = 不重试
  retryIntervalMs: number;
  failAction: "allow" | "ask" | "deny";
  askTimeoutSeconds: number;
  askTimeoutAction: "allow" | "deny";
  incompleteScriptAction: "ask" | "model";
  confidenceThreshold: number; // 仅 Jev 判定模型使用
}

/** 单日用量桶(db.JudgeDayUsage)。 */
export interface JudgeDayUsageView {
  date: string; // YYYY-MM-DD(UTC)
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** 兜底审批累计用量 + 近 N 天每日序列(db.JudgeUsage)。 */
export interface JudgeUsageView {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  daily: JudgeDayUsageView[];
}

/** 资产级拦截规则(db.AssetInterceptRule,GET /api/asset-intercept/rules 行)。 */
export interface AssetRule {
  id: number;
  enabled: boolean;
  kind: AssetInterceptKind;
  pattern: string;
  note: string;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---- 草稿(抽屉表单) ----

export interface RuleDraft {
  name: string;
  enabled: boolean;
  priority: number;
  matchTarget: MatchTarget;
  matchType: MatchType;
  pattern: string;
  action: RuleAction;
  message: string;
  timeoutEnabled: boolean;
  timeoutSeconds: number;
  timeoutAction: RuleTimeoutAction;
}

/** 新建默认值(对齐上游 defaultForm:deny / 工具名 / 字符串 / 超时 60s 拒绝)。 */
export function defaultRuleDraft(): RuleDraft {
  return {
    name: "",
    enabled: true,
    priority: 0,
    matchTarget: "tool_name",
    matchType: "string",
    pattern: "",
    action: "deny",
    message: "",
    timeoutEnabled: true,
    timeoutSeconds: 60,
    timeoutAction: "deny",
  };
}

/** 既有规则 → 草稿(编辑抽屉回填)。 */
export function ruleToDraft(r: InterceptRule): RuleDraft {
  return {
    name: r.name,
    enabled: r.enabled,
    priority: r.priority,
    matchTarget: r.matchTarget,
    matchType: r.matchType,
    pattern: r.pattern,
    action: r.action,
    message: r.message,
    timeoutEnabled: r.timeoutEnabled,
    timeoutSeconds: r.timeoutSeconds,
    timeoutAction: r.timeoutAction,
  };
}

export interface AssetRuleDraft {
  enabled: boolean;
  kind: AssetInterceptKind;
  pattern: string;
  note: string;
}

/** 新建默认值(对齐上游:fuzzy_domain)。 */
export function defaultAssetRuleDraft(): AssetRuleDraft {
  return { enabled: true, kind: "fuzzy_domain", pattern: "", note: "" };
}

/** 既有资产规则 → 草稿。 */
export function assetRuleToDraft(r: AssetRule): AssetRuleDraft {
  return { enabled: r.enabled, kind: r.kind, pattern: r.pattern, note: r.note };
}

// ---- 原始 payload(snake_case) ----

interface RawRule {
  id?: number;
  name?: string;
  enabled?: boolean;
  priority?: number;
  match_target?: string;
  match_type?: string;
  pattern?: string;
  action?: string;
  message?: string;
  timeout_enabled?: boolean;
  timeout_seconds?: number;
  timeout_action?: string;
  created_at?: string;
  updated_at?: string;
}

interface RawJudge {
  enabled?: boolean;
  profile_id?: number;
  prompt?: string;
  timeout_seconds?: number;
  retry_count?: number;
  retry_interval_ms?: number;
  fail_action?: string;
  ask_timeout_seconds?: number;
  ask_timeout_action?: string;
  incomplete_script_action?: string;
  confidence_threshold?: number;
}

interface RawJudgeDay {
  date?: string;
  calls?: number;
  input_tokens?: number;
  output_tokens?: number;
}

interface RawUsage {
  calls?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  daily?: RawJudgeDay[];
}

interface RawAssetRule {
  id?: number;
  enabled?: boolean;
  kind?: string;
  pattern?: string;
  note?: string;
  builtin?: boolean;
  created_at?: string;
  updated_at?: string;
}

// ---- 映射 ----

export function mapRule(r: RawRule): InterceptRule {
  return {
    id: r.id ?? 0,
    name: r.name ?? "",
    enabled: r.enabled === true,
    priority: r.priority ?? 0,
    matchTarget: (r.match_target === "tool_input" ? "tool_input" : "tool_name") as MatchTarget,
    matchType: (r.match_type === "regex" ? "regex" : "string") as MatchType,
    pattern: r.pattern ?? "",
    action: (r.action === "allow" || r.action === "ask" ? r.action : "deny") as RuleAction,
    message: r.message ?? "",
    timeoutEnabled: r.timeout_enabled === true,
    timeoutSeconds: r.timeout_seconds ?? 60,
    timeoutAction: (r.timeout_action === "allow" ? "allow" : "deny") as RuleTimeoutAction,
    createdAt: r.created_at ?? "",
    updatedAt: r.updated_at ?? "",
  };
}

export function mapJudge(j: RawJudge): JudgeConfigView {
  return {
    enabled: j.enabled === true,
    profileId: j.profile_id ?? 0,
    prompt: j.prompt ?? "",
    timeoutSeconds: j.timeout_seconds ?? 15,
    retryCount: j.retry_count ?? 0,
    retryIntervalMs: j.retry_interval_ms ?? 1000,
    failAction: (j.fail_action === "allow" || j.fail_action === "ask" || j.fail_action === "deny"
      ? j.fail_action
      : "ask") as JudgeConfigView["failAction"],
    askTimeoutSeconds: j.ask_timeout_seconds ?? 300,
    askTimeoutAction: (j.ask_timeout_action === "allow" ? "allow" : "deny") as "allow" | "deny",
    incompleteScriptAction: (j.incomplete_script_action === "ask" ? "ask" : "model") as "ask" | "model",
    confidenceThreshold: j.confidence_threshold ?? 0.55,
  };
}

export function mapJudgeUsage(u: RawUsage): JudgeUsageView {
  return {
    calls: u.calls ?? 0,
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_tokens ?? 0,
    cacheWriteTokens: u.cache_write_tokens ?? 0,
    daily: (u.daily ?? []).map((d) => ({
      date: d.date ?? "",
      calls: d.calls ?? 0,
      inputTokens: d.input_tokens ?? 0,
      outputTokens: d.output_tokens ?? 0,
    })),
  };
}

export function mapAssetRule(r: RawAssetRule): AssetRule {
  return {
    id: r.id ?? 0,
    enabled: r.enabled === true,
    kind: (r.kind ?? "fuzzy_domain") as AssetInterceptKind,
    pattern: r.pattern ?? "",
    note: r.note ?? "",
    builtin: r.builtin === true,
    createdAt: r.created_at ?? "",
    updatedAt: r.updated_at ?? "",
  };
}

// ---- 请求体构造(snake_case) ----

export function ruleBody(d: RuleDraft): Record<string, unknown> {
  return {
    name: d.name,
    enabled: d.enabled,
    priority: d.priority,
    match_target: d.matchTarget,
    match_type: d.matchType,
    pattern: d.pattern,
    action: d.action,
    message: d.message,
    timeout_enabled: d.timeoutEnabled,
    timeout_seconds: d.timeoutSeconds,
    timeout_action: d.timeoutAction,
  };
}

export function assetRuleBody(d: AssetRuleDraft): Record<string, unknown> {
  return { enabled: d.enabled, kind: d.kind, pattern: d.pattern.trim(), note: d.note };
}

export function judgeBody(c: JudgeConfigView): Record<string, unknown> {
  return {
    enabled: c.enabled,
    profile_id: c.profileId,
    prompt: c.prompt,
    timeout_seconds: c.timeoutSeconds,
    retry_count: c.retryCount,
    retry_interval_ms: c.retryIntervalMs,
    fail_action: c.failAction,
    ask_timeout_seconds: c.askTimeoutSeconds,
    ask_timeout_action: c.askTimeoutAction,
    incomplete_script_action: c.incompleteScriptAction,
    confidence_threshold: c.confidenceThreshold,
  };
}

// ---- 校验 ----

/** 规则草稿预校验(镜像 server validateInterceptRuleReq 必填项);返回 "" 表示通过。 */
export function validateRuleDraft(d: RuleDraft): string {
  if (!d.name.trim()) return "规则名称不能为空";
  if (!d.pattern.trim()) return "匹配内容不能为空";
  return "";
}

/**
 * JS RegExp 无法解析时返回 true:可能是 Go RE2 独有语法(如内联 flag (?i)),
 * 仅作预览警示,最终合法性由服务端编译判定。
 */
export function regexNeedsGoSyntax(pattern: string): boolean {
  if (!pattern) return false;
  try {
    new RegExp(pattern);
    return false;
  } catch {
    return true;
  }
}

/** 资产规则草稿预校验(pattern 必填;cidr 轻校验;exact_ip 交服务端 net.ParseIP);返回 "" 表示通过。 */
export function validateAssetDraft(d: AssetRuleDraft): string {
  if (!d.pattern.trim()) return "匹配内容不能为空";
  if (d.kind === "cidr" && !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(d.pattern.trim())) {
    return "cidr 不是有效网段(形如 192.168.0.0/16)";
  }
  return "";
}

// ---- 展示辅助 ----

/** token 数压缩展示(1.2k / 2.5M),用于兜底审批用量统计。 */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

export const MATCH_TARGET_LABELS: Record<MatchTarget, string> = { tool_name: "工具名", tool_input: "工具入参" };
export const MATCH_TYPE_LABELS: Record<MatchType, string> = { string: "字符串", regex: "正则" };

// ---- 资产规则 kind 元信息 ----

export const ASSET_KIND_OPTIONS: { value: AssetInterceptKind; label: string; group: string; placeholder: string }[] = [
  { value: "exact_domain", label: "精确域名", group: "精确匹配", placeholder: "example.gov.cn" },
  { value: "exact_ip", label: "精确 IP", group: "精确匹配", placeholder: "203.0.113.10" },
  { value: "exact_url", label: "精确 URL", group: "精确匹配", placeholder: "https://example.gov.cn/login" },
  { value: "fuzzy_domain", label: "模糊域名", group: "模糊匹配", placeholder: ".gov.cn" },
  { value: "fuzzy_ip", label: "模糊 IP", group: "模糊匹配", placeholder: "203.0.113." },
  { value: "fuzzy_url", label: "模糊 URL", group: "模糊匹配", placeholder: "/admin" },
  { value: "cidr", label: "网段 CIDR", group: "网段", placeholder: "192.168.0.0/16" },
];

export function assetKindLabel(kind: string): string {
  return ASSET_KIND_OPTIONS.find((o) => o.value === kind)?.label ?? kind;
}

/** kind 徽章配色:cidr sky / fuzzy amber / exact emerald。 */
export function assetKindCls(kind: string): string {
  if (kind === "cidr") return "border-sky-500/40 text-sky-600 dark:text-sky-400";
  if (kind.startsWith("fuzzy_")) return "border-amber-500/40 text-amber-600 dark:text-amber-400";
  return "border-emerald-500/40 text-emerald-600 dark:text-emerald-400";
}

/** kind → 输入框提示文案。 */
export function assetKindHint(kind: string): string {
  if (kind === "cidr") return "IPv4/IPv6 网段,如 192.168.0.0/16";
  if (kind.startsWith("fuzzy_")) return "子串/后缀匹配,如 .gov.cn、203.0.113.";
  return "完全一致才命中";
}

// ---- 工具拦截范围分组 ----

/** SDK 工具不入库(对每个 agent 生效,无 per-agent 绑定),硬编码进范围弹窗(对齐上游)。 */
function sdkTool(key: string, description: string): ScopeTool {
  return { key, system: true, description, kind: "builtin" };
}

const SDK_EXEC = [
  sdkTool("Bash", "执行 Bash 命令"),
  sdkTool("WebFetch", "抓取网页内容"),
  sdkTool("web_search", "网页搜索"),
  sdkTool("shell_open", "打开持久终端会话"),
  sdkTool("shell_send", "向终端会话发送命令"),
  sdkTool("shell_read", "读取终端会话输出"),
  sdkTool("shell_close", "关闭终端会话"),
  sdkTool("shell_list", "列出终端会话"),
];

const SDK_WRITE = [
  sdkTool("Write", "写入文件"),
  sdkTool("Edit", "编辑文件"),
  sdkTool("MultiEdit", "批量编辑文件"),
];

const SDK_KEYS = new Set([
  "Bash",
  "WebFetch",
  "web_search",
  "shell_open",
  "shell_send",
  "shell_read",
  "shell_close",
  "shell_list",
  "Write",
  "Edit",
  "MultiEdit",
]);

/** 范围勾选分组的工具行最小形状(GET /api/tools 行 / useToolsStore.items 均满足)。 */
export interface ScopeTool {
  key: string;
  system?: boolean;
  description?: string;
  kind?: string;
}

/** 范围勾选分组(SDK 执行 / SDK 写入 / 内置 / 自定义;空组滤掉)。 */
export function groupScopeTools(dbTools: ScopeTool[]): { label: string; tools: ScopeTool[] }[] {
  const sys: ScopeTool[] = [];
  const custom: ScopeTool[] = [];
  for (const t of dbTools) {
    if (SDK_KEYS.has(t.key)) continue; // 已被 SDK 硬编码组覆盖
    (t.system ? sys : custom).push({ key: t.key, system: t.system, description: t.description, kind: t.kind });
  }
  return [
    { label: "SDK 执行类", tools: SDK_EXEC },
    { label: "SDK 写入类", tools: SDK_WRITE },
    { label: "内置工具", tools: sys },
    { label: "自定义工具", tools: custom },
  ].filter((g) => g.tools.length > 0);
}
