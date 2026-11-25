// stores/notify/notifyFields.ts — 通知渠道的表单模型层(字段表/解析器/config+filter 构造)。
// 与 useNotifyStore 拆开是因为这一份是**数据**而不是视图:它描述每种渠道有哪些字段、
// 各自该用什么控件,以及表单文本 ↔ 配置值(JSON)的单向构造。新增渠道只需要动这里。
// 掩码契约(notify/mask.go,已 grep 核实):
// - 回显的凭据字段是 "__masked__" 或 "__masked__:…尾6位"
// - 原样回传 = 保留库中原值;显式传空串 = 清空该字段;给新值 = 覆盖
// - config 里的掩码字符串只能在**顶层**凭据键出现(结构体内部夹带会被 server 拒掉)
// server 校验(notify/channel.go):必填/格式由 server Validate 把关,这里只做表层归一化。

// ---- 字段表 ----

export type FieldKind = "text" | "password" | "number" | "select" | "textarea" | "switch" | "kv" | "list";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
}

/** 渠道类型的展示名(webhook/telegram 上游即用英文标识)。 */
export const KIND_LABEL: Record<string, string> = {
  dingtalk: "钉钉机器人",
  feishu: "飞书机器人",
  wecom: "企业微信机器人",
  webhook: "通用 Webhook",
  telegram: "Telegram",
  email: "SMTP 邮件",
};

/** 各渠道的配置字段定义(与 notify/*.go 各渠道的 cfg 键一致,已逐一核对)。 */
export const CHANNEL_FIELDS: Record<string, FieldDef[]> = {
  dingtalk: [
    { key: "webhook", label: "Webhook 地址", kind: "text", placeholder: "https://oapi.dingtalk.com/robot/send?access_token=..." },
    { key: "secret", label: "加签密钥", kind: "password", help: "机器人开启「加签」安全设置时必填" },
  ],
  feishu: [
    { key: "webhook", label: "Webhook 地址", kind: "text", placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/..." },
    { key: "secret", label: "校验密钥", kind: "password", help: "机器人开启「签名校验」时必填" },
  ],
  wecom: [{ key: "webhook", label: "Webhook 地址", kind: "text", placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." }],
  webhook: [
    { key: "url", label: "目标地址", kind: "text", placeholder: "https://your-endpoint.example.com/hook" },
    {
      key: "method",
      label: "请求方法",
      kind: "select",
      options: [
        { value: "POST", label: "POST" },
        { value: "PUT", label: "PUT" },
        { value: "PATCH", label: "PATCH" },
        { value: "GET", label: "GET" },
      ],
    },
    { key: "headers", label: "请求头", kind: "kv", help: "每行 KEY=VALUE;Authorization=Bearer xxx" },
    { key: "body_template", label: "JSON 模板", kind: "textarea", help: "Go template:{{.Title}} {{.Severity}} {{json .Summary}}" },
  ],
  telegram: [
    { key: "bot_token", label: "Bot Token", kind: "password", placeholder: "123456:ABC-DEF..." },
    { key: "chat_id", label: "Chat ID", kind: "text", placeholder: "-1001234567890" },
    { key: "base_url", label: "API 地址", kind: "text", placeholder: "https://api.telegram.org", help: "留空即用官方地址;自建反代时填写" },
  ],
  email: [
    { key: "host", label: "SMTP 服务器", kind: "text", placeholder: "smtp.example.com" },
    { key: "port", label: "端口", kind: "number", placeholder: "587", help: "587=STARTTLS,465=隐式 TLS" },
    { key: "username", label: "用户名", kind: "text" },
    { key: "password", label: "密码/授权码", kind: "password" },
    { key: "from", label: "发件人", kind: "text", placeholder: "ctf-pentest@example.com" },
    { key: "to", label: "收件人", kind: "list", help: "逗号或空白分隔多个地址" },
    { key: "tls", label: "启用 TLS", kind: "switch", help: "关闭=明文(仅内网调试用)" },
  ],
};

export const SEVERITY_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "不限级别" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "critical", label: "严重" },
];

// ---- 表单草稿 ----

export interface ChannelForm {
  /** 编辑时的渠道 id;null = 新建 */
  id: number | null;
  name: string;
  kind: string;
  mode: "realtime" | "digest";
  enabled: boolean;
  /** 空串 = 不带 rate_per_min(server 套用类型默认限流) */
  ratePerMin: string;
  config: Record<string, unknown>;
  minSeverity: string;
  includeText: string;
  excludeText: string;
  taskIDsText: string;
  assetIDsText: string;
  onStatusChange: boolean;
}

export const emptyForm = (kind: string): ChannelForm => ({
  id: null,
  name: "",
  kind,
  mode: "realtime",
  enabled: true,
  ratePerMin: "",
  config: {},
  minSeverity: "",
  includeText: "",
  excludeText: "",
  taskIDsText: "",
  assetIDsText: "",
  onStatusChange: false,
});

// ---- 解析器 ----

/** parseKV 解析「每行 KEY=VALUE」的文本域。 */
export function parseKV(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf("=");
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

/** parseIDs 解析逗号/空白分隔的正整数 id 列表(0/负数/非数字丢弃)。 */
export function parseIDs(text: string): number[] {
  return text
    .split(/[\s,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** parseKeywords 解析行/逗号分隔的关键词列表(漏洞类型名可能含空格,所以按行或逗号切)。 */
export function parseKeywords(text: string): string[] {
  return text
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** isMasked 与 server notify.IsMasked 同判:带 __masked__ 前缀 = 未修改的凭据。 */
export function isMasked(v: unknown): boolean {
  return typeof v === "string" && v.startsWith("__masked__");
}

// ---- 构造(表单 → 请求体)----

/**
 * buildConfig 把表单 config 按字段表构造为渠道配置。
 * 唯一的规则:掩码值原样送回(=「这个字段没改」);其余按用户输入提交,空串即清空。
 */
export function buildConfig(form: ChannelForm): Record<string, unknown> {
  const defs = CHANNEL_FIELDS[form.kind] ?? [];
  const out: Record<string, unknown> = {};
  for (const d of defs) {
    const raw = form.config[d.key];
    if (isMasked(raw)) {
      out[d.key] = raw;
      continue;
    }
    if (d.kind === "switch") {
      out[d.key] = raw === true;
      continue;
    }
    if (d.kind === "number") {
      const n = Number(raw);
      out[d.key] = Number.isFinite(n) && n > 0 ? n : 0;
      continue;
    }
    if (d.kind === "kv") {
      out[d.key] = parseKV(String(raw ?? ""));
      continue;
    }
    if (d.kind === "list") {
      out[d.key] = String(raw ?? "")
        .split(/[\s,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }
    out[d.key] = String(raw ?? "").trim();
  }
  return out;
}

/** buildFilter 表单过滤文本 → snake_case filter(server notify.Filter)。 */
export function buildFilter(form: ChannelForm): Record<string, unknown> {
  return {
    min_severity: form.minSeverity || "",
    vulnclass_include: parseKeywords(form.includeText),
    vulnclass_exclude: parseKeywords(form.excludeText),
    task_ids: parseIDs(form.taskIDsText),
    asset_ids: parseIDs(form.assetIDsText),
    on_status_change: form.onStatusChange,
  };
}

/** 保存请求体(POST/PATCH 共用;id 由调用方决定是否带上)。 */
export function channelBody(form: ChannelForm): Record<string, unknown> {
  const rate = form.ratePerMin.trim();
  return {
    name: form.name.trim(),
    kind: form.kind,
    mode: form.mode,
    enabled: form.enabled,
    config: buildConfig(form),
    filter: buildFilter(form),
    ...(rate === "" ? {} : { rate_per_min: Number(rate) }),
  };
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}
