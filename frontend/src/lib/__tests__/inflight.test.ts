// inflight.test.ts — 在途状态展示的纯函数:状态行文案 + 卡住判定。
import { describe, expect, it } from "vitest";
import { inflightStatusLine, isStalled, type InflightCall } from "../inflight";

const NOW = Date.parse("2026-11-23T06:41:00Z");

function call(extra: Partial<InflightCall> = {}): InflightCall {
  return {
    sessionId: "conv-1",
    worker: "auto",
    taskId: "",
    profile: "lin",
    model: "deepseek-v4-pro",
    state: "streaming",
    startedAt: "2026-11-23T06:40:21Z",
    ...extra,
  };
}

describe("inflightStatusLine", () => {
  it("命中会话:配置/模型 + 状态 + 秒数", () => {
    const line = inflightStatusLine([call()], "conv-1", NOW);
    expect(line).toBe("处理中 · lin/deepseek-v4-pro · 生成中 · 已 39s");
  });

  it("连接中状态与空 profile 的文案", () => {
    const line = inflightStatusLine([call({ state: "connecting", profile: "" })], "conv-1", NOW);
    expect(line).toBe("处理中 · deepseek-v4-pro · 连接中 · 已 39s");
  });

  it("无本会话条目(轮次间隙)→ null,调用方回退「处理中…」", () => {
    expect(inflightStatusLine([call({ sessionId: "conv-9" })], "conv-1", NOW)).toBeNull();
    expect(inflightStatusLine([], "conv-1", NOW)).toBeNull();
  });

  it("多条在途取最新一条;秒数不为负(时钟偏差钳到 0)", () => {
    const older = call({ startedAt: "2026-11-23T06:40:00Z", state: "connecting" });
    const newer = call({ startedAt: "2026-11-23T06:40:50Z", model: "m2" });
    expect(inflightStatusLine([older, newer], "conv-1", NOW)).toContain("m2");
    expect(inflightStatusLine([call({ startedAt: "2026-11-23T06:41:30Z" })], "conv-1", NOW)).toContain("已 0s");
  });
});

describe("isStalled", () => {
  it("连接中超过 30s = 疑似卡住", () => {
    expect(isStalled(call({ state: "connecting" }), NOW)).toBe(true);
  });
  it("连接中 30s 内不算;生成中多久都不算", () => {
    expect(isStalled(call({ state: "connecting", startedAt: "2026-11-23T06:40:45Z" }), NOW)).toBe(false);
    expect(isStalled(call({ state: "streaming", startedAt: "2026-11-23T06:35:00Z" }), NOW)).toBe(false);
  });
  it("畸形 startedAt → false(不误报)", () => {
    expect(isStalled(call({ startedAt: "" }), NOW)).toBe(false);
  });
});
