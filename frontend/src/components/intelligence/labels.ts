// components/intelligence/labels.ts — 情报三分类与状态的中文文案/徽章配色。
// kind 取值以 server 为准(db.ValidIntelligenceStatus):credential / lead / sensitive_data;
// 状态值同源:credential(unverified/verified/invalid)、lead(pending/in_progress/dismissed/converted)、
// sensitive_data(suspected/confirmed/dismissed)。
import type { IntelligenceKind } from "../../lib/types";

export const INTEL_KINDS: { value: IntelligenceKind; label: string }[] = [
  { value: "credential", label: "凭据" },
  { value: "lead", label: "线索" },
  { value: "sensitive_data", label: "敏感数据" },
];

export const INTEL_STATUS_LABELS: Record<IntelligenceKind, Record<string, string>> = {
  credential: { unverified: "未验证", verified: "已验证", invalid: "已失效" },
  lead: { pending: "待跟进", in_progress: "跟进中", dismissed: "已忽略", converted: "已转化" },
  sensitive_data: { suspected: "疑似", confirmed: "已确认", dismissed: "已忽略" },
};

export function kindLabel(kind: string): string {
  return INTEL_KINDS.find((k) => k.value === kind)?.label ?? kind;
}

export function statusLabel(kind: string, status: string): string {
  return INTEL_STATUS_LABELS[kind as IntelligenceKind]?.[status] ?? status;
}

export function confidenceLabel(confidence: string): string {
  return confidence === "observed" ? "实测" : "推测";
}

/** kind 徽章配色(slate+emerald 基调,双写 dark:)。 */
export function kindBadgeClass(kind: string): string {
  switch (kind) {
    case "credential":
      return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
    case "lead":
      return "bg-sky-500/10 text-sky-600 dark:text-sky-400";
    case "sensitive_data":
      return "bg-amber-500/10 text-amber-600 dark:text-amber-400";
    default:
      return "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
  }
}

/** 状态徽章配色:按验证/确认结论分语义色(kind 目前不影响配色,保留参数以扩展)。 */
export function statusBadgeClass(_kind: string, status: string): string {
  if (status === "verified" || status === "confirmed" || status === "converted") {
    return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
  }
  if (status === "invalid") return "bg-red-500/10 text-red-600 dark:text-red-400";
  if (status === "suspected" || status === "in_progress") {
    return "bg-amber-500/10 text-amber-600 dark:text-amber-400";
  }
  return "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
}

/** 凭据解析状态文案(server credentials.state)。 */
export function credentialStateLabel(state: string): string {
  switch (state) {
    case "queued":
      return "排队中";
    case "processing":
      return "解析中";
    case "ready":
      return "已解析";
    case "error":
      return "解析失败";
    default:
      return state || "未知";
  }
}
