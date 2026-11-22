// lib/scheduleDisplay.ts — 计划任务展示辅助(语义移植上游 web/src/lib/schedule-display.ts,
// commit 6997a46;i18n 中文词表硬编码自 web/src/i18n/schedule-messages.ts,桌面版无 en)。
// 语义来源:server 的计划规则域是 once(指定日期)/weekly(按周)时间窗
// (server/schedules.go scheduleRequest / db/schedules.go TaskSchedule),全库无 cron;
// 描述族围绕该时间窗模型:describePeriod(运行周期)/describeWindow(时间窗口)/
// timezoneLabel/nextWindowLabel/statusLabel/historyActionText 等对照上游同名函数。

import type { Schedule, ScheduleHistoryEntry } from "./types";

/** 上游 schedule.weekday.1-7 词表(周一为 1)。 */
export const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/** 上游 schedule.status.* 词表。 */
const STATUS_LABELS: Record<string, string> = {
  waiting: "等待窗口",
  running: "窗口运行中",
  outside: "窗口外",
  completed: "已完成",
  error: "错误",
  paused: "已暂停",
};

/** 上游 schedule.history.* 词表(时间线动作)。 */
const HISTORY_ACTION_LABELS: Record<string, string> = {
  running: "窗口开始",
  outside: "窗口结束",
  completed: "计划完成",
  waiting: "等待窗口",
  paused: "计划暂停",
  resume: "恢复任务",
  pause: "暂停任务",
  error: "执行错误",
};

// ---- Schedule 描述族(上游 schedule-display 移植) ----

const NOT_SET = "未设置";

/** "HH:MM"/"HH:MM:SS" → "HH:MM";空 → 未设置。 */
export function formatClock(value?: string | null): string {
  if (!value) return NOT_SET;
  return value.slice(0, 5);
}

/** "2026-11-23" → "2026年11月23日"(不做时区换算以免跨日);其余原样;空 → 未设置。 */
export function formatDateValue(value?: string | null): string {
  if (!value) return NOT_SET;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
}

/** 运行周期:一次性(· 日期[ 至 截止])或按周(· 星期列表)。上游 periodLabel。 */
export function describePeriod(item: Schedule): string {
  if (item.scheduleType === "once") {
    const from = formatDateValue(item.runDate);
    return item.endDate ? `一次性 · ${from} 至 ${formatDateValue(item.endDate)}` : `一次性 · ${from}`;
  }
  const selected = (item.weekdays ?? []).map((day) => WEEKDAY_LABELS[day - 1]).filter(Boolean);
  return selected.length > 0 ? `每周 · ${selected.join("、")}` : "每周 · 未选择星期";
}

/** 窗口起点:一次性为「日期 HH:MM」,按周为「HH:MM」。上游 startLabel。 */
export function startLabel(item: Schedule): string {
  return item.scheduleType === "once"
    ? `${formatDateValue(item.runDate)} ${formatClock(item.startTime)}`
    : formatClock(item.startTime);
}

/** 窗口终点:截止日期 24:00 / 跨午夜标注(次日)/ 持续运行。上游 endLabel。 */
export function endLabel(item: Schedule): string {
  if (item.scheduleType === "once" && item.endDate) {
    return `${formatDateValue(item.endDate)} ${item.endTime ? formatClock(item.endTime) : "24:00"}`;
  }
  if (!item.endTime) return "持续运行";
  const end = formatClock(item.endTime);
  const nextDay = end <= formatClock(item.startTime) ? "（次日）" : "";
  return `${end}${nextDay}`;
}

/** 时间窗口:「start 至 end」或「start 起持续运行」。上游 windowLabel。 */
export function describeWindow(item: Schedule): string {
  const start = startLabel(item);
  return item.endTime || (item.scheduleType === "once" && item.endDate)
    ? `${start} 至 ${endLabel(item)}`
    : `${start} 起持续运行`;
}

/** 时区:北京/系统(带名称)。上游 timezoneLabel。 */
export function timezoneLabel(item: Schedule): string {
  return item.timezoneMode === "beijing"
    ? "中国北京时间"
    : item.timezone
      ? `系统时区（${item.timezone}）`
      : "系统当前时区";
}

/** 一般时间显示(时间线/最近运行);空 → —。 */
export function formatScheduleTime(value?: string | null): string {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

/** 下次窗口时间:按计划时区格式化 "2026/11/23 18:00";非法/为空回退。上游 nextWindowLabel。 */
export function nextWindowLabel(value?: string | null, timezone?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone && timezone !== "Local" ? timezone : undefined,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return formatScheduleTime(value);
  }
}

/** 状态徽章文案;未知回退「未知状态」。上游 statusText。 */
export function statusLabel(item: Schedule): string {
  return STATUS_LABELS[item.status] ?? "未知状态";
}

/** 时间线动作文案;未知回退「状态变化」。上游 historyActionText。 */
export function historyActionLabel(action: string): string {
  return HISTORY_ACTION_LABELS[action] ?? "状态变化";
}

/**
 * 服务端计划错误文案。桌面 server 直接返回中文
 * (schedules.go 归一化与启动错误),故原样保留——保留函数以对齐上游
 * scheduleErrorText 的「用户内容逐字透传」语义。
 */
export function scheduleErrorText(value?: string | null): string {
  return value ?? "";
}

/** 类型再出口:时间线条目(页面/store 共用)。 */
export type { ScheduleHistoryEntry };
