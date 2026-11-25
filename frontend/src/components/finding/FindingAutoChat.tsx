import { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, ChevronDown, ChevronUp, History, Loader2, Plus, Send, Square, Trash2 } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import { renderMarkdown } from '../../lib/markdown';
import { mergeActivities, mapActivity } from '../../lib/activityMerge';
import type { Activity } from '../../lib/types';
import { useToastStore } from '../../stores/useToastStore';
import Modal from '../common/Modal';

// 漏洞 AI 对话(Task 14,语义对照 up:web/src/components/finding-auto-chat.tsx):
// 从发现详情直接与 agent 对话,走桌面会话端点(server/conversations.go,已 grep 核实):
// - 建会话:  POST /api/conversations {agent_key,title}(首条消息带 @[漏洞#id 标题] 引用前缀,
//             server/chat_mentions.go 按该语法落快照,与上游同契约)
// - 历史/增量:GET /api/conversations/{id}/messages?since=<cursor> → {items,cursor,running}
// - 发送:    POST /api/conversations/{id}/messages {message} → 202(轮询增量直到 running=false)
// - 停止/删除:POST /api/conversations/{id}/stop;DELETE /api/conversations/{id}
// - 会话列表: GET /api/conversations → {conversations:[…+running]}(按 agent + 标题前缀过滤本漏洞的)
// auto 会话 id 记 localStorage(上游同 key);报告会话由详情页以 initialConversationId 传入。

const POLL_MS = 1000;

interface ConversationRow {
  id: number;
  agent_key?: string;
  title?: string;
  updated_at?: string;
  running?: boolean;
}

function conversationTitle(findingId: string, title: string): string {
  return `漏洞 #${findingId} · ${title}`;
}

/** 单条消息:用户气泡;助手正文懒加载 detail(列表接口不回 detail);工具/思考折叠行。 */
function ConvMessage({ convId, a }: { convId: number; a: Activity }) {
  const [detail, setDetail] = useState<string>(a.detail ?? '');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || detail || loading) return;
    setLoading(true);
    try {
      const r = await api<{ detail?: string }>(
        `/api/conversations/${convId}/messages/${a.seq}`,
      );
      setDetail(r.detail ?? '');
    } catch {
      setDetail('');
    } finally {
      setLoading(false);
    }
  };

  if (a.kind === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-xl bg-emerald-600 px-3 py-2 text-sm text-white">
          <pre className="whitespace-pre-wrap break-words font-sans">{detail || a.summary}</pre>
        </div>
      </div>
    );
  }
  const isStep = a.kind === 'tool_use' || a.kind === 'tool_result' || a.kind === 'thinking';
  if (isStep) {
    return (
      <div className="ml-4 text-xs">
        <button
          type="button"
          onClick={() => void toggle()}
          className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-slate-500 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800/60"
        >
          {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronUp className="h-3 w-3 shrink-0" />}
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{a.tool || a.kind}</span>
          <span className="min-w-0 flex-1 truncate">{a.summary}</span>
          {a.isError && <span className="shrink-0 text-red-500">失败</span>}
        </button>
        {open && (
          <div className="markdown-body mt-1 border-l-2 border-slate-200 pl-3 dark:border-slate-700">
            {loading ? '加载中…' : detail ? renderMarkdown(detail) : a.summary}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="markdown-body text-sm">
      {detail || a.summary ? renderMarkdown(detail || a.summary) : <span className="text-slate-400">…</span>}
    </div>
  );
}

export default function FindingAutoChat({
  findingId,
  findingTitle,
  agentKey = 'auto',
  agentLabel = 'Auto Agent',
  promptPlaceholder = '向 Agent 提问本漏洞的相关问题…',
  initialConversationId,
  open,
  onOpenChange,
}: {
  findingId: string;
  findingTitle: string;
  /** 对话绑定的 agent key(auto=平台助手 / reporter=报告 Agent) */
  agentKey?: string;
  agentLabel?: string;
  promptPlaceholder?: string;
  /** 报告对话入口:详情页带入 finding.report_conversation_id */
  initialConversationId?: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const push = useToastStore((s) => s.push);
  const [conversation, setConversation] = useState<ConversationRow | null>(null);
  const [messages, setMessages] = useState<Activity[]>([]);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [manualEmpty, setManualEmpty] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<ConversationRow[]>([]);
  const cursorRef = useRef(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const safeTitle = findingTitle.replace(/[[\]\r\n]/g, ' ').trim().slice(0, 100);
  const storageKey = `ctf-pentest.finding.${agentKey}-conversation.${findingId}`;

  const createConversation = useCallback(async () => {
    setManualEmpty(false);
    setMessages([]);
    setRunning(false);
    setLoading(true);
    try {
      const created = await api<ConversationRow>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ agent_key: agentKey, title: conversationTitle(findingId, safeTitle) }),
      });
      try {
        globalThis.localStorage?.setItem(storageKey, String(created.id));
      } catch {
        /* 无持久化环境忽略 */
      }
      setConversation(created);
    } catch (e) {
      push(e instanceof Error ? e.message : '创建会话失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [agentKey, findingId, safeTitle, storageKey, push]);

  // 开面板时定位会话:优先外部传入(报告对话)→ localStorage(auto)→ 新建
  useEffect(() => {
    if (!open || conversation || manualEmpty) return;
    if (initialConversationId && initialConversationId > 0) {
      setConversation({ id: initialConversationId, agent_key: agentKey, title: conversationTitle(findingId, safeTitle) });
      return;
    }
    let storedId = 0;
    try {
      storedId = agentKey === 'auto' ? Number(globalThis.localStorage?.getItem(storageKey)) : 0;
    } catch {
      storedId = 0;
    }
    if (Number.isSafeInteger(storedId) && storedId > 0) {
      setConversation({ id: storedId, agent_key: agentKey, title: conversationTitle(findingId, safeTitle) });
      return;
    }
    void createConversation();
  }, [open, conversation, manualEmpty, initialConversationId, agentKey, findingId, safeTitle, storageKey, createConversation]);

  // 面板打开/运行中拉取本漏洞的历史会话列表
  useEffect(() => {
    if (!open || (!historyOpen && !running)) return;
    let live = true;
    const load = async () => {
      try {
        const r = await api<{ conversations?: ConversationRow[] }>('/api/conversations');
        if (!live) return;
        const prefix = `漏洞 #${findingId} ·`;
        setHistory((r.conversations ?? []).filter((c) => c.agent_key === agentKey && (c.title ?? '').startsWith(prefix)));
      } catch {
        if (live) setHistory([]);
      }
    };
    void load();
    const timer = window.setInterval(load, 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [open, historyOpen, running, agentKey, findingId]);

  // 会话切换:游标归零(拉全量历史)
  useEffect(() => {
    cursorRef.current = 0;
    setMessages([]);
    setRunning(false);
  }, [conversation?.id]);

  // 历史 + 增量轮询:?since=0 拉全量;running 期间 1s 续轮(会话端点无 SSE,上游同轮询语义)。
  useEffect(() => {
    if (!open || !conversation) return;
    let live = true;
    let timer = 0;
    const poll = async () => {
      try {
        const page = await api<{ items?: unknown[]; cursor?: number; running?: boolean }>(
          `/api/conversations/${conversation.id}/messages?since=${cursorRef.current}`,
        );
        if (!live) return;
        const items = (page.items ?? []).map(mapActivity).filter((m): m is Activity => m !== null);
        if (items.length) setMessages((cur) => mergeActivities(cur, items));
        cursorRef.current = Math.max(cursorRef.current, page.cursor ?? 0);
        setRunning(Boolean(page.running));
        if (page.running) timer = window.setTimeout(poll, POLL_MS);
      } catch (e) {
        if (!live) return;
        // 会话已被删除(状态码在 ApiError.status;message 是服务端文本)→ 清缓存回到新建
        if (e instanceof ApiError && e.status === 404) {
          try {
            globalThis.localStorage?.removeItem(storageKey);
          } catch {
            /* 忽略 */
          }
          setConversation(null);
          setRunning(false);
          return;
        }
        timer = window.setTimeout(poll, POLL_MS * 2);
      }
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, conversation, running, storageKey]);

  // 新消息滚到底部
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [messages.length, open]);

  const send = async () => {
    const question = input.trim();
    if (!conversation || !question || sending || running) return;
    setSending(true);
    setInput('');
    const firstQuestion = !messages.some((m) => m.kind === 'user');
    const message = firstQuestion ? `@[漏洞#${findingId} ${safeTitle}] ${question}` : question;
    try {
      await api(`/api/conversations/${conversation.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message }),
      });
      setRunning(true);
    } catch (e) {
      setInput(question);
      push(e instanceof Error ? e.message : '发送失败', 'error');
    } finally {
      setSending(false);
    }
  };

  const selectHistory = (item: ConversationRow) => {
    setManualEmpty(false);
    setMessages([]);
    setRunning(false);
    setConversation(item);
    try {
      globalThis.localStorage?.setItem(storageKey, String(item.id));
    } catch {
      /* 忽略 */
    }
    setHistoryOpen(false);
  };

  const deleteConversation = async () => {
    if (!conversation) return;
    try {
      await api(`/api/conversations/${conversation.id}`, { method: 'DELETE' });
      try {
        globalThis.localStorage?.removeItem(storageKey);
      } catch {
        /* 忽略 */
      }
      setConversation(null);
      setMessages([]);
      setRunning(false);
      setManualEmpty(true);
      setHistory((items) => items.filter((h) => h.id !== conversation.id));
      push('会话已删除', 'success');
    } catch (e) {
      push(e instanceof Error ? e.message : '删除失败', 'error');
    }
  };

  const stop = async () => {
    if (!conversation || stopping || !running) return;
    setStopping(true);
    try {
      await api(`/api/conversations/${conversation.id}/stop`, { method: 'POST', body: JSON.stringify({}) });
    } catch (e) {
      push(e instanceof Error ? e.message : '停止失败', 'error');
    } finally {
      setStopping(false);
    }
  };

  return (
    <Modal open={open} onClose={() => onOpenChange(false)} title={agentLabel} width="46rem">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Bot className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <span className="min-w-0 flex-1 truncate">
            漏洞 #{findingId} · {safeTitle}
          </span>
          {running && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              运行中
            </span>
          )}
          <button
            type="button"
            onClick={() => void createConversation()}
            title="新建会话"
            className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title="历史会话"
            className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <History className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void deleteConversation()}
            disabled={!conversation}
            title="删除当前会话"
            className="rounded p-1 hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-slate-800"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
        {historyOpen && (
          <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-1 dark:border-slate-700">
            {history.length === 0 ? (
              <p className="px-2 py-2 text-xs text-slate-400">暂无本漏洞的会话</p>
            ) : (
              history.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectHistory(item)}
                  className={`flex w-full flex-col rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                    conversation?.id === item.id ? 'bg-slate-100 dark:bg-slate-800' : ''
                  }`}
                >
                  <span className="break-words">{item.title}</span>
                  <span className="text-slate-400">
                    #{item.id}
                    {item.running ? ' · 运行中' : ''}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
        <div
          ref={viewportRef}
          className="flex max-h-[55vh] min-h-40 flex-col gap-3 overflow-y-auto rounded-lg border border-slate-200 p-3 dark:border-slate-700"
        >
          {loading ? (
            <p className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载会话…
            </p>
          ) : messages.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">
              {conversation ? '发送第一条消息开始对话' : '新建或选择会话后开始对话'}
            </p>
          ) : (
            messages.map((m) => <ConvMessage key={m.seq} convId={conversation?.id ?? 0} a={m} />)
          )}
        </div>
        <div className="rounded-lg border border-slate-200 focus-within:border-emerald-400 dark:border-slate-700">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            disabled={!conversation || loading || sending || running}
            placeholder={promptPlaceholder}
            className="w-full resize-none rounded-lg bg-transparent px-3 py-2 text-sm outline-none disabled:opacity-50"
          />
          <div className="flex items-center justify-between px-3 pb-2 text-xs text-slate-400">
            <span>Enter 发送,Shift+Enter 换行</span>
            {running ? (
              <button
                type="button"
                onClick={() => void stop()}
                disabled={stopping}
                title="停止"
                className="rounded-md border border-red-300 p-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:hover:bg-red-950"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void send()}
                disabled={!input.trim() || sending}
                title="发送"
                className="rounded-md bg-emerald-600 p-1.5 text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
