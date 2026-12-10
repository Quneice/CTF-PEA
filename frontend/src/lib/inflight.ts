// lib/inflight.ts — 在途调用展示的纯函数:UI 文案与卡住判定,便于单测。
import type { InflightCall } from "../stores/useInflightStore";

export type { InflightCall };

/** 连接中超过该毫秒数视为疑似卡住(排队/限流/网络),面板标警示色。 */
export const CONNECTING_STALL_MS = 30_000;

function elapsedSec(call: InflightCall, now: number): number | null {
  const started = Date.parse(call.startedAt);
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.floor((now - started) / 1000));
}

/**
 * 本会话在途调用的"处理中"行文案:
 * `处理中 · <profile>/<model> · 生成中|连接中 · 已 Ns`。
 * profile 为空只显示 model。没有本会话的条目(轮次间隙、尚未发请求)返回 null,
 * 调用方回退为朴素的「处理中…」。多条在途取 startedAt 最新的。
 */
export function inflightStatusLine(calls: InflightCall[], sessionId: string, now: number): string | null {
  let latest: InflightCall | null = null;
  for (const c of calls) {
    if (c.sessionId !== sessionId) continue;
    if (latest == null || Date.parse(c.startedAt) >= Date.parse(latest.startedAt)) latest = c;
  }
  if (latest == null) return null;
  const secs = elapsedSec(latest, now);
  const who = latest.profile ? `${latest.profile}/${latest.model}` : latest.model;
  const state = latest.state === "streaming" ? "生成中" : "连接中";
  const tail = secs == null ? "" : ` · 已 ${secs}s`;
  return `处理中 · ${who} · ${state}${tail}`;
}

/**
 * 卡住判定:仍在连接中且超过 CONNECTING_STALL_MS(还没收到第一个流事件)。
 * 生成中无论多久都不算——那是在出活。畸形时间戳一律不算(宁漏报不误报)。
 */
export function isStalled(call: InflightCall, now: number): boolean {
  if (call.state !== "connecting") return false;
  const secs = elapsedSec(call, now);
  return secs != null && secs * 1000 >= CONNECTING_STALL_MS;
}
