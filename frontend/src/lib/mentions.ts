// lib/mentions.ts — 文本中的 @agent 提及解析(Phase 2 基建)。
// 语义移植 up:web/src/lib/chat-mentions.ts(6997a46)activeMention 的边界规则:
// 1) `@` 前是词字符(含 . + / -)时不算提及(如邮箱 a@recon.com);
// 2) 提及 token 以非词字符结尾(@recon-detail 优先于 @recon,不拆分);
// 3) 大小写不敏感(上游 mentionSearch 全小写比对),返回规范 agent key。
// 上游按 kind/id 引用资产,桌面 chat 按 agent key 提及,故匹配目标为 agents 列表。

export interface MentionAgent {
  key: string;
  name: string;
}

export interface Mention {
  /** 命中的规范 agent key */
  key: string;
  /** `@key` 在原文中的起止下标(半开区间:[start, end)) */
  start: number;
  end: number;
}

/** 提及 token 的结束边界:后随词字符/连字符说明是更长 token 的一部分。 */
const KEY_TAIL_BOUNDARY = /(?![\w-])/;
/** 上游 activeMention 的前缀边界:`@` 前是这些字符时不算提及。 */
const MENTION_PREFIX_BLOCK = /[\w.+/-]/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 解析 text 中所有 @agent-key 提及,按出现位置升序返回。
 * 长 key 优先匹配;同一位置只报一次;大小写不敏感。
 */
export function parseMentions(text: string, agents: MentionAgent[]): Mention[] {
  const byStart = new Map<number, Mention>();
  // 长 key 优先,保证 @recon-detail 整体命中而不是 @recon
  const sorted = [...agents].sort((a, b) => b.key.length - a.key.length);
  for (const agent of sorted) {
    if (!agent.key) continue;
    const re = new RegExp(`@${escapeRegExp(agent.key)}${KEY_TAIL_BOUNDARY.source}`, "gi");
    for (const m of text.matchAll(re)) {
      const start = m.index;
      if (start > 0 && MENTION_PREFIX_BLOCK.test(text[start - 1])) continue;
      if (byStart.has(start)) continue;
      byStart.set(start, { key: agent.key, start, end: start + m[0].length });
    }
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start);
}
