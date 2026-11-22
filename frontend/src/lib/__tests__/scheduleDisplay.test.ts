import { describe, expect, it } from "vitest";
import {
  WEEKDAY_LABELS,
  describePeriod,
  describeWindow,
  formatClock,
  historyActionLabel,
  nextWindowLabel,
  scheduleErrorText,
  statusLabel,
  timezoneLabel,
} from "../scheduleDisplay";
import type { Schedule } from "../types";

// 语义移植上游 web/src/lib/schedule-display.ts(6997a46)+ schedule-messages 中文词表:
// describePeriod/describeWindow/timezoneLabel/statusLabel/historyActionLabel 对照上游
// periodLabel/windowLabel/timezoneLabel/statusText/historyActionText,i18n 中文串硬编码
// (桌面版无 en)。规则域为 server 的 once/weekly 时间窗(全库无 cron)。

function schedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 1,
    name: "周末持续扫描",
    remark: "",
    enabled: true,
    timezoneMode: "beijing",
    timezone: "Asia/Shanghai",
    scheduleType: "weekly",
    weekdays: [6, 7],
    startTime: "18:00",
    endTime: "",
    startImmediately: false,
    status: "waiting",
    taskIds: [1, 2],
    ...overrides,
  };
}

describe("WEEKDAY_LABELS(上游 schedule.weekday.1-7 词表)", () => {
  it("周一到周日", () => {
    expect(WEEKDAY_LABELS).toEqual(["周一", "周二", "周三", "周四", "周五", "周六", "周日"]);
  });
});

describe("describePeriod(运行周期)", () => {
  it("按周:列出选中星期", () => {
    expect(describePeriod(schedule())).toBe("每周 · 周六、周日");
  });

  it("按周:未选星期", () => {
    expect(describePeriod(schedule({ weekdays: [] }))).toBe("每周 · 未选择星期");
  });

  it("一次性:仅开始日期", () => {
    expect(describePeriod(schedule({ scheduleType: "once", runDate: "2026-11-23" }))).toBe(
      "一次性 · 2026年11月23日",
    );
  });

  it("一次性:带截止日期", () => {
    expect(
      describePeriod(schedule({ scheduleType: "once", runDate: "2026-11-23", endDate: "2026-11-24" })),
    ).toBe("一次性 · 2026年11月23日 至 2026年11月24日");
  });

  it("一次性:未设日期显示未设置", () => {
    expect(describePeriod(schedule({ scheduleType: "once", runDate: "" }))).toBe("一次性 · 未设置");
  });
});

describe("describeWindow(时间窗口)", () => {
  it("按周无结束时间:持续运行", () => {
    expect(describeWindow(schedule())).toBe("18:00 起持续运行");
  });

  it("按周带结束时间", () => {
    expect(describeWindow(schedule({ endTime: "22:00" }))).toBe("18:00 至 22:00");
  });

  it("结束时间早于开始时间标注次日", () => {
    expect(describeWindow(schedule({ startTime: "22:00", endTime: "02:00" }))).toBe("22:00 至 02:00（次日）");
  });

  it("一次性带截止日期:无结束时间按 24:00", () => {
    expect(
      describeWindow(schedule({ scheduleType: "once", runDate: "2026-11-23", endDate: "2026-11-24" })),
    ).toBe("2026年11月23日 18:00 至 2026年11月24日 24:00");
  });

  it("一次性无截止/结束时间:起持续运行", () => {
    expect(describeWindow(schedule({ scheduleType: "once", runDate: "2026-11-23" }))).toBe(
      "2026年11月23日 18:00 起持续运行",
    );
  });
});

describe("formatClock / timezoneLabel / statusLabel / historyActionLabel", () => {
  it("formatClock 截取 HH:MM,空值给未设置", () => {
    expect(formatClock("18:05")).toBe("18:05");
    expect(formatClock("18:05:00")).toBe("18:05");
    expect(formatClock("")).toBe("未设置");
    expect(formatClock(undefined)).toBe("未设置");
  });

  it("timezoneLabel 三态", () => {
    expect(timezoneLabel(schedule())).toBe("中国北京时间");
    expect(timezoneLabel(schedule({ timezoneMode: "system", timezone: "" }))).toBe("系统当前时区");
    expect(timezoneLabel(schedule({ timezoneMode: "system", timezone: "Asia/Shanghai" }))).toBe(
      "系统时区（Asia/Shanghai）",
    );
  });

  it("statusLabel 覆盖全部状态,未知回退", () => {
    expect(statusLabel(schedule({ status: "waiting" }))).toBe("等待窗口");
    expect(statusLabel(schedule({ status: "running" }))).toBe("窗口运行中");
    expect(statusLabel(schedule({ status: "outside" }))).toBe("窗口外");
    expect(statusLabel(schedule({ status: "completed" }))).toBe("已完成");
    expect(statusLabel(schedule({ status: "error" }))).toBe("错误");
    expect(statusLabel(schedule({ status: "paused" }))).toBe("已暂停");
    expect(statusLabel(schedule({ status: "mystery" as Schedule["status"] }))).toBe("未知状态");
  });

  it("historyActionLabel 时间线动作词表,未知给状态变化", () => {
    expect(historyActionLabel("running")).toBe("窗口开始");
    expect(historyActionLabel("outside")).toBe("窗口结束");
    expect(historyActionLabel("completed")).toBe("计划完成");
    expect(historyActionLabel("paused")).toBe("计划暂停");
    expect(historyActionLabel("resume")).toBe("恢复任务");
    expect(historyActionLabel("pause")).toBe("暂停任务");
    expect(historyActionLabel("error")).toBe("执行错误");
    expect(historyActionLabel("manual_run")).toBe("状态变化");
  });
});

describe("nextWindowLabel / scheduleErrorText", () => {
  it("nextWindowLabel 按时区格式化,空值给 —", () => {
    expect(nextWindowLabel("2026-11-23T18:00:00+08:00", "Asia/Shanghai")).toBe("2026/11/23 18:00");
    expect(nextWindowLabel("", "Asia/Shanghai")).toBe("—");
    expect(nextWindowLabel(undefined)).toBe("—");
  });

  it("nextWindowLabel 非法时区回退本地格式,不抛异常", () => {
    expect(nextWindowLabel("2026-11-23T18:00:00+08:00", "Not/AZone")).not.toBe("");
  });

  it("scheduleErrorText 保留服务端中文原文", () => {
    expect(scheduleErrorText("任务 #3 已结束，无法立即运行")).toBe("任务 #3 已结束，无法立即运行");
    expect(scheduleErrorText(undefined)).toBe("");
  });
});
