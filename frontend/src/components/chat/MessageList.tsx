import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bot, Paperclip, Wrench } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown';
import { mentionSegments, type MentionAgent } from '@/lib/mentions';
import type { Activity } from '@/lib/types';

// 消息流:human turn(kind=user)右侧气泡(带 @提及 高亮 + 附件卡片);
// assistant 按动作类型分行:text/result 走 markdown,tool/thinking 折行展示。
// 列表端点 detail 懒加载省略 → 气泡/正文按需 fetchDetail(seq) 拉全量。
// server user 消息 detail 为 JSON {text, attachments}(带附件时),防御性解析。

interface MsgAttachment {
  name: string;
  path: string;
  size: number;
}

function fmtBytes(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(1)} KB`;
  return `${n} B`;
}

/** user turn 正文:JSON {text,attachments} 或纯文本(上游 parseUserBody 语义,防御解析)。 */
function parseUserBody(body: string): { text: string; attachments: MsgAttachment[] } {
  if (body.startsWith('{')) {
    try {
      const p = JSON.parse(body) as { text?: unknown; attachments?: unknown };
      if (p && Array.isArray(p.attachments)) {
        const atts = (p.attachments as MsgAttachment[]).filter((a) => a && typeof a.path === 'string');
        return { text: typeof p.text === 'string' ? p.text : '', attachments: atts };
      }
    } catch {
      /* 恰好以 { 开头的纯文本 */
    }
  }
  return { text: body, attachments: [] };
}

/** 提及高亮:普通文本段 + @agent-key 段交替。 */
function MentionText({ text, agents }: { text: string; agents: MentionAgent[] }) {
  return (
    <>
      {mentionSegments(text, agents).map((s, i) =>
        s.key ? (
          <span key={i} data-mention={s.key} className="rounded bg-emerald-500/40 px-1 font-medium text-amber-200">
            {s.text}
          </span>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

/** 懒加载全量正文(列表载荷省略 detail);inline 已有则不拉。 */
function useLazyDetail(
  seq: number,
  inline: string | undefined,
  fetchDetail?: (seq: number) => Promise<string>,
): string | null {
  const hasInline = !!inline && inline.length > 0;
  const [full, setFull] = useState<string | null>(hasInline ? inline! : null);
  useEffect(() => {
    setFull(hasInline ? inline! : null);
    if (hasInline || !fetchDetail) return;
    let live = true;
    fetchDetail(seq)
      .then((d) => {
        if (live) setFull(d.length > 0 ? d : null);
      })
      .catch(() => {
        /* 拉不到就留在摘要 */
      });
    return () => {
      live = false;
    };
  }, [seq, hasInline, inline, fetchDetail]);
  return full;
}

function UserBubble({
  m,
  agents,
  fetchDetail,
}: {
  m: Activity;
  agents: MentionAgent[];
  fetchDetail?: (seq: number) => Promise<string>;
}) {
  const full = useLazyDetail(m.seq, m.detail, fetchDetail);
  const { text, attachments } = parseUserBody(full ?? m.summary);
  return (
    <div className="flex justify-end">
      <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1.5">
        {attachments.length > 0 && (
          <div className="flex max-w-full flex-wrap justify-end gap-1.5">
            {attachments.map((a) => (
              <div
                key={a.path}
                title={a.path}
                className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                <Paperclip className="h-3 w-3 shrink-0 text-emerald-500" />
                <span className="max-w-[180px] truncate font-medium">{a.name}</span>
                <span className="shrink-0 opacity-70">{fmtBytes(a.size)}</span>
              </div>
            ))}
          </div>
        )}
        {text && (
          <div className="max-w-full whitespace-pre-wrap break-words rounded-xl bg-emerald-600 px-3 py-2 text-sm text-white">
            <MentionText text={text} agents={agents} />
          </div>
        )}
      </div>
    </div>
  );
}

function AgentBody({
  m,
  fetchDetail,
}: {
  m: Activity;
  fetchDetail?: (seq: number) => Promise<string>;
}) {
  const full = useLazyDetail(m.seq, m.detail, fetchDetail);
  const body = full ?? m.summary;
  return (
    <div
      className={`markdown-body min-w-0 max-w-[85%] text-sm ${m.isError ? 'text-red-500' : ''}`}
      data-kind={m.kind}
    >
      {renderMarkdown(body)}
    </div>
  );
}

export interface MessageListProps {
  messages: Activity[];
  running: boolean;
  /** running 期间的状态行文案(LLM 在途:模型/生成中/已耗时);缺省「处理中…」 */
  runningHint?: string | null;
  /** @提及 候选(高亮目标) */
  agents?: MentionAgent[];
  /** 懒加载正文(会话页 = store.fetchDetail);不传则退回摘要展示 */
  fetchDetail?: (seq: number) => Promise<string>;
  /** 空会话提示文案 */
  emptyHint?: string;
}

export default function MessageList({ messages, running, runningHint, agents = [], fetchDetail, emptyHint }: MessageListProps) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, running]);

  if (messages.length === 0 && !running) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-500 dark:text-slate-400">
        {emptyHint ?? '发送消息开始对话'}
      </div>
    );
  }

  return (
    <div className="space-y-2 px-4 py-3">
      {messages.map((m) => {
        if (m.kind === 'user') {
          return <UserBubble key={m.seq} m={m} agents={agents} fetchDetail={fetchDetail} />;
        }
        // 流式渲染的部分文本(text_partial)只在 running 时可见:完成后由
        // result/text 行承载全文,历史视图不重复渲染
        if (m.kind === 'text_partial' && !running) {
          return null;
        }
        if (m.kind === 'tool_use' || m.kind === 'tool_result') {
          return (
            <div key={m.seq} className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Wrench className="h-3.5 w-3.5 shrink-0" />
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{m.tool || m.kind}</span>
              <span className="truncate">{m.summary}</span>
              {m.isError && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />}
            </div>
          );
        }
        if (m.kind === 'thinking') {
          return (
            <div key={m.seq} className="text-xs italic text-slate-400 dark:text-slate-500">
              {m.summary}
            </div>
          );
        }
        // text / result / usage / 其他带正文的类型
        return (
          <div key={m.seq} className="flex gap-2">
            <Bot className={`mt-1 h-4 w-4 shrink-0 ${m.kind === 'result' ? 'text-emerald-500' : 'text-slate-400'}`} />
            <AgentBody m={m} fetchDetail={fetchDetail} />
          </div>
        );
      })}
      {running && (
        <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
          <Bot className="h-3.5 w-3.5" />
          <span className="animate-pulse">{runningHint || "处理中…"}</span>
        </div>
      )}
      <div ref={endRef} />
    </div>
  );
}
