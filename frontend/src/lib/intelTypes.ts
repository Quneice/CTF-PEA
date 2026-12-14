// lib/intelTypes.ts — 敏感信息中心的分类/状态文案与行映射。
// 分类值与 internal/intel/extract.go + db.asset_intel_items 保持一致。
import { mapAssetIntelItem, type RawAssetIntelItem } from "./assetMappers";
import type { AssetIntelItem } from "./types";

export interface IntelTypeOption {
  value: string;
  label: string;
  /** 徽章配色（完整类名字面量，Tailwind JIT 安全）。 */
  badge: string;
}

export const INTEL_TYPE_OPTIONS: IntelTypeOption[] = [
  { value: "api_key", label: "API Key", badge: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  { value: "cloud_key", label: "云凭据", badge: "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400" },
  { value: "db_uri", label: "数据库连接串", badge: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400" },
  { value: "account", label: "账号", badge: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  { value: "phone", label: "手机号", badge: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  { value: "email", label: "邮箱", badge: "bg-violet-500/10 text-violet-600 dark:text-violet-400" },
  { value: "id_card", label: "身份证", badge: "bg-rose-500/10 text-rose-600 dark:text-rose-400" },
  { value: "bank_card", label: "银行卡", badge: "bg-orange-500/10 text-orange-600 dark:text-orange-400" },
  { value: "user_record", label: "用户数据", badge: "bg-fuchsia-500/10 text-fuchsia-600 dark:text-fuchsia-400" },
  { value: "person", label: "人员信息", badge: "bg-teal-500/10 text-teal-600 dark:text-teal-400" },
  { value: "company", label: "公司名称", badge: "bg-blue-500/10 text-blue-600 dark:text-blue-400" },
  { value: "sensitive_data", label: "敏感数据", badge: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  { value: "credential", label: "凭据", badge: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  { value: "lead", label: "线索", badge: "bg-sky-500/10 text-sky-600 dark:text-sky-400" },
  { value: "other", label: "其他", badge: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
];

export function intelTypeOption(value: string): IntelTypeOption {
  return INTEL_TYPE_OPTIONS.find((o) => o.value === value) ?? INTEL_TYPE_OPTIONS[INTEL_TYPE_OPTIONS.length - 1];
}

export function intelTypeLabel(value: string): string {
  return intelTypeOption(value).label;
}

export function intelTypeBadgeClass(value: string): string {
  return intelTypeOption(value).badge;
}

export const INTEL_STATUS_OPTIONS = [
  { value: "suspected", label: "疑似" },
  { value: "confirmed", label: "已确认" },
  { value: "dismissed", label: "已忽略" },
];

export function intelStatusLabel(status: string): string {
  switch (status) {
    case "suspected":
      return "疑似";
    case "confirmed":
      return "已确认";
    case "dismissed":
      return "已忽略";
    case "new":
      return "新发现";
    case "verified":
      return "已验证";
    case "invalid":
      return "已失效";
    case "stale":
      return "已过期";
    default:
      return status || "未知";
  }
}

export function intelStatusBadgeClass(status: string): string {
  switch (status) {
    case "confirmed":
    case "verified":
      return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
    case "dismissed":
    case "invalid":
      return "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400";
    case "suspected":
    case "new":
      return "bg-amber-500/10 text-amber-600 dark:text-amber-400";
    default:
      return "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
  }
}

/** 列表接口返回的 attributes 是 JSON 字符串；360 视图是对象。统一解析。 */
function parseAttributes(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function mapIntelRow(raw: RawAssetIntelItem): AssetIntelItem {
  return mapAssetIntelItem({ ...raw, attributes: parseAttributes(raw.attributes) });
}

/** 值的单行预览（表格列用，详情抽屉展示全文）。 */
export function intelValuePreview(value: string, limit = 80): string {
  const chars = Array.from(value);
  const flat = chars.join("").replace(/\s+/g, " ");
  return flat.length > limit ? flat.slice(0, limit) + "…" : flat;
}
