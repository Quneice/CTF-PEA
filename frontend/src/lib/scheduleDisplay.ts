// lib/scheduleDisplay.ts — 计划任务展示辅助(语义移植上游 web/src/lib/schedule-display.ts,
// commit 6997a46;i18n 中文词表硬编码自 web/src/i18n/schedule-messages.ts,桌面版无 en)。
// 两块职责:
// - describeCron(expr):标准 5 段 cron 表达式 → 中文人话描述(每 N 分钟/每天 HH:MM 等)。
//   上游无 cron 概念;词表沿用 schedule-messages 的 每天/每周/周X/HH:MM 约定。
// - Schedule 描述族(describePeriod/describeWindow/…):对照上游 periodLabel/windowLabel/
//   timezoneLabel/nextWindowLabel/statusText/historyActionText,适配桌面 Schedule 类型
//   (lib/types.ts,snake_case → camelCase;规则域为 once(指定日期)/weekly(按周)时间窗)。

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

// ---- cron 描述(describeCron) ----

interface CronField {
  /** all/set:具体取值集合(values);step:整域步进(星线斜杠 N 形态) */
  kind: "set" | "step";
  /** kind=set 时的取值(升序去重);step 为空 */
  values: number[];
  /** kind=step 时的步长;恒为 1 于 set */
  step: number;
}

/** 解析单个 cron 域;「星线斜杠 N」整域步进记为 step,其余(列表/区间/区间步进)展开为取值集合。 */
function parseCronField(raw: string, min: number, max: number): CronField | null {
  const parts = raw.split(",");
  if (parts.length === 1 && parts[0].startsWith("*/")) {
    const step = Number(parts[0].slice(2));
    if (!Number.isInteger(step) || step < 1) return null;
    return { kind: "step", values: [], step };
  }
  const all = new Set<number>();
  for (const part of parts) {
    const slash = part.indexOf("/");
    const step = slash >= 0 ? Number(part.slice(slash + 1)) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    const rangePart = slash >= 0 ? part.slice(0, slash) : part;
    const bounds = rangePart === "*" ? [String(min), String(max)] : rangePart.split("-");
    const lo = Number(bounds[0]);
    const hi = Number(bounds[bounds.length - 1]);
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
    if (lo < min || hi > max || lo > hi) return null;
    if (slash >= 0) {
      for (let v = lo; v <= hi; v += step) all.add(v);
    } else {
      for (let v = lo; v <= hi; v++) all.add(v);
    }
  }
  const values = [...all].sort((a, b) => a - b);
  return values.length > 0 ? { kind: "set", values, step: 1 } : null;
}

function two(n: number): string {
  return String(n).padStart(2, "0");
}

function isFullDomain(f: CronField, min: number, max: number): boolean {
  return f.kind === "set" && f.values.length === max - min + 1;
}

/** 星期取值 → 词表描述:单日"每周一",连续区间"周一至周五",列表"每周一、周三"(0/7=周日)。 */
function describeWeekdays(days: number[]): string {
  const norm = [...new Set(days.map((d) => (d === 0 ? 7 : d)))].sort((a, b) => a - b);
  if (norm.length === 1) return `每${WEEKDAY_LABELS[norm[0] - 1]}`;
  let contiguous = true;
  for (let i = 1; i < norm.length; i++) {
    if (norm[i] !== norm[i - 1] + 1) {
      contiguous = false;
      break;
    }
  }
  if (contiguous) return `${WEEKDAY_LABELS[norm[0] - 1]}至${WEEKDAY_LABELS[norm[norm.length - 1] - 1]}`;
  return `每${norm.map((d) => WEEKDAY_LABELS[d - 1]).join("、")}`;
}

/** 限定小时内分钟步进/全通配 → "每天 09:00 至 09:59 每 N 分钟"。 */
function describeHourSpan(hours: number[], step: number): string {
  const lo = hours[0];
  const hi = hours[hours.length - 1];
  const rhythm = step === 1 ? "每分钟" : `每 ${step} 分钟`;
  return `每天 ${two(lo)}:00 至 ${two(hi)}:59 ${rhythm}`;
}

/**
 * 标准 5 段 cron(分 时 日 月 周)→ 中文描述;无法识别时原样返回,永不抛异常。
 * 常见形态:"每 5 分钟"(分钟域步进)、"每天 09:00"、"周一至周五 09:00"、"每月 1 日 09:00"。
 */
export function describeCron(expr: string): string {
  const raw = expr.trim();
  const fields = raw.split(/\s+/);
  if (fields.length !== 5) return expr;
  const minute = parseCronField(fields[0], 0, 59);
  const hour = parseCronField(fields[1], 0, 23);
  const dom = parseCronField(fields[2], 1, 31);
  const month = parseCronField(fields[3], 1, 12);
  const dow = parseCronField(fields[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dow) return expr;

  const minuteAll = isFullDomain(minute, 0, 59);
  const hourAll = isFullDomain(hour, 0, 23);
  const domAll = isFullDomain(dom, 1, 31);
  const monthAll = isFullDomain(month, 1, 12);
  const dowAll = isFullDomain(dow, 0, 7);

  // 全通配 → 每分钟
  if (minuteAll && hourAll && domAll && monthAll && dowAll) return "每分钟";
  // 每 N 分钟:分钟整域步进 + 其余全通配
  if (minute.kind === "step" && hourAll && domAll && monthAll && dowAll) {
    return minute.step === 1 ? "每分钟" : `每 ${minute.step} 分钟`;
  }
  // 每 N 小时:小时整域步进 + 分钟整点 + 其余全通配
  if (
    hour.kind === "step" &&
    minute.kind === "set" &&
    minute.values.length === 1 &&
    minute.values[0] === 0 &&
    domAll &&
    monthAll &&
    dowAll
  ) {
    return hour.step === 1 ? "每小时" : `每 ${hour.step} 小时`;
  }
  // 每小时(固定分):小时全通配 + 分钟取值集合
  if (minute.kind === "set" && hourAll && domAll && monthAll && dowAll) {
    return minute.values.length === 1 && minute.values[0] === 0
      ? "每小时"
      : `每小时第 ${minute.values.join("、")} 分`;
  }
  // 限定小时内的分钟步进/全通配 → "每天 09:00 至 09:59 每 N 分钟"
  if (
    (minute.kind === "step" || minuteAll) &&
    hour.kind === "set" &&
    domAll &&
    monthAll &&
    dowAll
  ) {
    return describeHourSpan(hour.values, minute.kind === "step" ? minute.step : 1);
  }

  // 具体时刻:分钟与小时均为取值集合 → 笛卡尔积 HH:MM 列表(超过 8 个不展开)
  if (minute.kind !== "set" || hour.kind !== "set") return expr;
  const times: string[] = [];
  for (const h of hour.values) {
    for (const m of minute.values) times.push(`${two(h)}:${two(m)}`);
  }
  times.sort();
  if (times.length === 0 || times.length > 8) return expr;

  let qualifier = "每天";
  if (!monthAll && !domAll) qualifier = `每年 ${month.values.join("、")} 月 ${dom.values.join("、")} 日`;
  else if (!domAll) qualifier = `每月 ${dom.values.join("、")} 日`;
  else if (!monthAll) qualifier = `每年 ${month.values.join("、")} 月`;
  else if (!dowAll) qualifier = describeWeekdays(dow.values);
  return `${qualifier} ${times.join("、")}`;
}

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
