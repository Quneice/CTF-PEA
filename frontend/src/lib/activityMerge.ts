// lib/activityMerge.ts — 任务活动流的合并 / 去重 / 会话分树(Phase 2 Task 5)。
// 语义移植 up:web/src/lib/activity-merge.ts + sessions-tab.tsx 的 sessionKeyOf:
// - 持久化活动的 seq 是唯一身份:历史页、SSE 补播、直播尾帧可能重叠乱序,
//   一切数据源都经 mergeActivities 合并,重放绝不产生重复行。
// - 会话键与 server 约定一致(server.go parseActivitySession):
//   main | main:<seg> | plan | intent:<ID>;system 是前端审计流键(llm_switch 等)。

import type { Activity } from "./types";

/** 会话键:main:<seg> | plan | intent:<id> | system | unknown。 */
export type SessionKey = string;

export interface SessionKeyParts {
  kind: "main" | "plan" | "intent" | "system" | "unknown";
  seg?: number;
  intentId?: string;
}

/**
 * 合并两个活动列表:按 seq 去重(同 seq 后到者覆盖,如懒加载 detail 补全),
 * 结果按 seq 升序。incoming 为空返回原引用,避免无谓的 setState。
 */
export function mergeActivities(current: Activity[], incoming: Activity[]): Activity[] {
  if (incoming.length === 0) return current;
  const bySeq = new Map<number, Activity>();
  for (const a of current) bySeq.set(a.seq, a);
  for (const a of incoming) bySeq.set(a.seq, a);
  return [...bySeq.values()].sort((p, q) => p.seq - q.seq);
}

/** server activityDTO(snake_case)→ 桌面 Activity(camelCase);畸形帧返回 null。 */
export function mapActivity(raw: unknown): Activity | null {
  if (raw == null || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  const seq = typeof a.seq === "number" ? a.seq : Number(a.seq);
  if (!Number.isFinite(seq)) return null;
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
  const metadata =
    a.metadata != null && typeof a.metadata === "object" ? (a.metadata as Record<string, unknown>) : undefined;
  return {
    seq,
    intentId: str(a.intent_id),
    worker: typeof a.worker === "string" ? a.worker : "",
    ts: typeof a.ts === "string" ? a.ts : "",
    kind: str(a.kind) as Activity["kind"],
    tool: str(a.tool),
    toolUseId: str(a.tool_use_id),
    isError: a.is_error === true,
    summary: typeof a.summary === "string" ? a.summary : "",
    detail: str(a.detail),
    metadata,
    sourceTaskId: str(a.source_task_id),
    inherited: a.inherited === true,
    mainSeg: num(a.main_seg),
    inputTokens: num(a.input_tokens),
    outputTokens: num(a.output_tokens),
    cacheReadTokens: num(a.cache_read_tokens),
    cacheWriteTokens: num(a.cache_write_tokens),
  };
}

/** 活动路由到会话键(worker=planner 覆盖 Goal Agent round-0,单一 Plan 会话)。 */
export function sessionKeyOf(a: Activity): SessionKey {
  if (a.worker === "system" || a.kind === "llm_switch" || a.kind === "llm_failover") return "system";
  if (a.worker === "mainagent") return `main:${a.mainSeg ?? 0}`;
  if (a.worker === "planner") return "plan";
  if (a.intentId) return `intent:${a.intentId}`;
  return "unknown";
}

/** 树键反解(main:3 → {kind:'main',seg:3})。 */
export function parseSessionKey(key: SessionKey): SessionKeyParts {
  if (key.startsWith("main:")) {
    const seg = Number(key.slice(5));
    return Number.isFinite(seg) ? { kind: "main", seg } : { kind: "unknown" };
  }
  if (key.startsWith("intent:")) return { kind: "intent", intentId: key.slice(7) };
  if (key === "plan") return { kind: "plan" };
  if (key === "system") return { kind: "system" };
  return { kind: "unknown" };
}

export interface SessionsSplit {
  /** 主 Agent 会话(全部分段合并;渲染时按 mainSeg 再分) */
  main: Activity[];
  /** 计划/目标 Agent 会话 */
  plan: Activity[];
  /** 系统审计流(llm_switch / llm_failover / worker=system) */
  system: Activity[];
  /** 无法归位的活动 */
  unknown: Activity[];
  /** 意图(Worker)子会话:intentId → 活动 */
  intents: Record<string, Activity[]>;
}

/** 跨 session 分组:各组互斥、组内升序(输入已按 seq 升序)。 */
export function splitSessions(all: Activity[]): SessionsSplit {
  const split: SessionsSplit = { main: [], plan: [], system: [], unknown: [], intents: {} };
  for (const a of all) {
    const key = sessionKeyOf(a);
    if (key === "system") split.system.push(a);
    else if (key.startsWith("main:")) split.main.push(a);
    else if (key === "plan") split.plan.push(a);
    else if (key === "unknown") split.unknown.push(a);
    else {
      const id = key.slice("intent:".length);
      (split.intents[id] ??= []).push(a);
    }
  }
  return split;
}

export function emptySplit(): SessionsSplit {
  return { main: [], plan: [], system: [], unknown: [], intents: {} };
}
