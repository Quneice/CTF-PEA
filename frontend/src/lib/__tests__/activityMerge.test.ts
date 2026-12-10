import { describe, expect, it } from "vitest";
import { mapActivity, mergeActivities, parseSessionKey, sessionKeyOf, splitSessions } from "../activityMerge";
import type { Activity } from "../types";

function act(seq: number, extra: Partial<Activity> = {}): Activity {
  return {
    seq,
    worker: "mainagent",
    ts: "2026-01-01T00:00:00Z",
    kind: "text",
    summary: `s${seq}`,
    ...extra,
  };
}

describe("mergeActivities(按 seq 去重合并)", () => {
  it("乱序到达按 seq 升序归位", () => {
    const merged = mergeActivities([act(12), act(10)], [act(11), act(13)]);
    expect(merged.map((a) => a.seq)).toEqual([10, 11, 12, 13]);
  });

  it("相同 seq 不重复:后到者覆盖(重放/SSE 补播场景)", () => {
    const first = act(7, { summary: "旧" });
    const merged = mergeActivities([first, act(6)], [act(7, { summary: "新" })]);
    expect(merged).toHaveLength(2);
    expect(merged.map((a) => a.seq)).toEqual([6, 7]);
    expect(merged.find((a) => a.seq === 7)?.summary).toBe("新");
  });

  it("incoming 为空返回原引用(不触发无谓更新)", () => {
    const current = [act(1)];
    expect(mergeActivities(current, [])).toBe(current);
  });

  it("两侧都空返回空数组", () => {
    expect(mergeActivities([], [])).toEqual([]);
  });

  it("与上游 up:activity-merge 语义一致:全量经此合并可幂等", () => {
    const a = [act(3), act(1), act(2)];
    const once = mergeActivities([], a);
    const twice = mergeActivities(once, a);
    expect(twice.map((x) => x.seq)).toEqual([1, 2, 3]);
    expect(twice).toHaveLength(3);
  });
});

describe("mapActivity(server snake_case DTO → 桌面 camelCase Activity)", () => {
  it("字段重命名: intent_id/tool_use_id/is_error/main_seg/source_task_id/token*", () => {
    const a = mapActivity({
      seq: 9,
      intent_id: "11",
      worker: "work#1",
      ts: "2026-01-01T01:02:03Z",
      kind: "tool_use",
      tool: "nmap",
      tool_use_id: "tu_1",
      is_error: true,
      summary: "扫描",
      detail: "详情",
      source_task_id: "5",
      inherited: true,
      main_seg: 2,
      input_tokens: 10,
      output_tokens: 20,
      cache_read_tokens: 3,
      cache_write_tokens: 4,
    });
    expect(a).toMatchObject({
      seq: 9,
      intentId: "11",
      toolUseId: "tu_1",
      isError: true,
      sourceTaskId: "5",
      inherited: true,
      mainSeg: 2,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
    });
  });

  it("畸形输入返回 null;seq 非法返回 null", () => {
    expect(mapActivity(null)).toBeNull();
    expect(mapActivity("str")).toBeNull();
    expect(mapActivity({ worker: "mainagent" })).toBeNull();
    expect(mapActivity({ seq: "abc" })).toBeNull();
  });
});

describe("sessionKeyOf(活动 → 稳定会话键,语义对照上游 sessions-tab)", () => {
  it("mainagent 按 main_seg 分段;缺省段 0", () => {
    expect(sessionKeyOf(act(1, { worker: "mainagent", mainSeg: 2 }))).toBe("main:2");
    expect(sessionKeyOf(act(1, { worker: "mainagent" }))).toBe("main:0");
  });

  it("planner → plan(含 Goal Agent round-0)", () => {
    expect(sessionKeyOf(act(1, { worker: "planner", kind: "intent" }))).toBe("plan");
  });

  it("worker 活动按 intentId 分树", () => {
    expect(sessionKeyOf(act(1, { worker: "work#1", intentId: "11" }))).toBe("intent:11");
  });

  it("system worker 与 llm_switch/llm_failover → system 审计流", () => {
    expect(sessionKeyOf(act(1, { worker: "system" }))).toBe("system");
    expect(sessionKeyOf(act(1, { kind: "llm_switch" }))).toBe("system");
    expect(sessionKeyOf(act(1, { kind: "llm_failover" }))).toBe("system");
  });

  it("无法归位 → unknown", () => {
    expect(sessionKeyOf(act(1, { worker: "ghost" }))).toBe("unknown");
  });

  it("parseSessionKey 反解树键", () => {
    expect(parseSessionKey("main:3")).toEqual({ kind: "main", seg: 3 });
    expect(parseSessionKey("main:0")).toEqual({ kind: "main", seg: 0 });
    expect(parseSessionKey("plan")).toEqual({ kind: "plan" });
    expect(parseSessionKey("intent:11")).toEqual({ kind: "intent", intentId: "11" });
    expect(parseSessionKey("system")).toEqual({ kind: "system" });
    expect(parseSessionKey("bogus")).toEqual({ kind: "unknown" });
  });
});

describe("splitSessions(跨 session 分组正确)", () => {
  it("主会话/计划/系统/意图子会话互斥归位,组内按 seq 升序", () => {
    const all = [
      act(6, { worker: "mainagent", mainSeg: 0 }),
      act(4, { worker: "work#2", intentId: "12", kind: "tool_result" }),
      act(9, { worker: "planner", kind: "intent" }),
      act(2, { worker: "work#1", intentId: "11" }),
      act(8, { worker: "mainagent", mainSeg: 1 }),
      act(7, { kind: "llm_switch" }),
      act(5, { worker: "work#2", intentId: "12", kind: "tool_use" }),
      act(3, { worker: "ghost" }),
    ];
    const split = splitSessions(all);
    expect(split.main.map((a) => a.seq)).toEqual([6, 8]);
    expect(split.plan.map((a) => a.seq)).toEqual([9]);
    expect(split.system.map((a) => a.seq)).toEqual([7]);
    expect(split.unknown.map((a) => a.seq)).toEqual([3]);
    expect(Object.keys(split.intents).sort()).toEqual(["11", "12"]);
    expect(split.intents["11"]!.map((a) => a.seq)).toEqual([2]);
    expect(split.intents["12"]!.map((a) => a.seq)).toEqual([4, 5]);
  });

  it("空输入 → 空分组结构", () => {
    expect(splitSessions([])).toEqual({ main: [], plan: [], system: [], unknown: [], intents: {} });
  });
});
