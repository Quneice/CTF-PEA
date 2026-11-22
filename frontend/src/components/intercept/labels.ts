// components/intercept/labels.ts — 审批域展示文案/徽章配色(slate+emerald+dark: 双写)。
// 语义对照上游 approval-records.tsx 的 StatusBadge / MatchCell / executionLabels(6997a46)。
import type { InterceptHistory } from "@/lib/types";

/** 审批状态 → 中文 + 徽章配色(批准 emerald / 拒绝 red / 待审批 amber / 超时 slate)。 */
export const APPROVAL_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "待审批", cls: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  allowed: { label: "已放行", cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  denied: { label: "已拒绝", cls: "bg-red-500/10 text-red-600 dark:text-red-400" },
  timeout: { label: "已超时", cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
};

export function approvalStatus(status: string): { label: string; cls: string } {
  return APPROVAL_STATUS[status] ?? { label: status, cls: APPROVAL_STATUS.timeout.cls };
}

/** 判定来源 → 中文;legacy 行无 decision_source 时按规则/理由前缀推断(对齐 server)。 */
export function decisionSource(row: InterceptHistory): string {
  if (row.decisionSource) return SOURCE_LABELS[row.decisionSource] ?? "未知";
  if (row.ruleId) return SOURCE_LABELS.rule;
  return row.reason.startsWith("[模型]") ? SOURCE_LABELS.model : SOURCE_LABELS.unknown;
}

export const SOURCE_LABELS: Record<string, string> = {
  rule: "规则命中",
  model: "模型判定",
  manual: "人工决策",
  unknown: "未知来源",
};

/** 规则动作/生效动作文案。 */
export const ACTION_LABELS: Record<string, string> = {
  allow: "放行",
  ask: "转人工",
  deny: "拒绝",
};

/** 审查快照 execution_status → 中文。 */
export const EXECUTION_LABELS: Record<string, string> = {
  not_started: "尚未开始",
  not_executed: "未执行(已拦截)",
  awaiting_result: "等待执行结果",
  succeeded: "执行成功",
  failed: "执行失败",
  unknown: "执行结果未知",
};

/** 关联位置:任务 #id / 会话 #id / 无。 */
export function originLabel(row: InterceptHistory): string {
  if (row.taskId) return `任务 #${row.taskId}`;
  if (row.conversationId) return `会话 #${row.conversationId}`;
  return "无关联";
}
