import { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, Loader2, MessageCircleQuestion, Send, Square } from 'lucide-react';
import Drawer from '@/components/common/Drawer';
import { api } from '@/lib/api';
import { openSSE } from '@/lib/sse';
import { renderMarkdown } from '@/lib/markdown';
import type { SideQuestion } from '@/lib/types';

// 侧问工作台(旁路提问,不干扰主会话上下文)。语义移植 up:use-side-questions.ts:
// - 历史/提问/清空走 parent 路径:GET|POST|DELETE <parent>/side-questions
//   (server/side_questions.go:任务域 parent = /api/tasks/{id}/chat 或 /api/tasks/{id}/intents/{iid})
// - 运行中的请求订阅 SSE /api/side-questions/{id}/events,只监听命名事件
//   snapshot|cleared(与上游 useSideQuestions 的 addEventListener 集合一致);
//   snapshot 帧即该请求最新快照(server 无单条 GET 路由,首帧便是全量状态)
// - 打开面板时 2s 轮询历史兜底(SSE 丢失/断流时自愈)
// 字段映射:server snake_case → 桌面 SideQuestion(camelCase,lib/types.ts)。
// 独立自包含组件:Task 25 chat 升级直接复用。

const POLL_MS = 2000;

function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `btw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  );
}

interface RawSideModel {
  model?: string;
  name?: string;
  format?: string;
  profile_id?: number;
}

interface RawSideExchange {
  id?: string;
  ordinal?: number;
  client_request_id?: string;
  question?: string;
  answer?: string;
  status?: SideQuestion['status'];
  error?: string;
  model?: RawSideModel;
  snapshot_at?: string;
  created_at?: string;
  sequence?: number;
  context?: {
    phase?: NonNullable<SideQuestion['context']>['phase'];
    recent_exchanges?: number;
    history_summarized?: boolean;
    snapshot_summarized?: boolean;
    estimated_input_tokens?: number;
    input_budget?: number;
    output_tokens?: number;
    overflow_retried?: boolean;
  };
}

function mapSide(raw: unknown): SideQuestion | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as RawSideExchange;
  if (!r.id) return null;
  const ctx = r.context;
  return {
    id: r.id,
    ordinal: r.ordinal ?? 0,
    clientRequestId: r.client_request_id ?? '',
    question: r.question ?? '',
    answer: r.answer ?? '',
    status: r.status ?? 'failed',
    error: r.error,
    model: {
      model: r.model?.model ?? '',
      name: r.model?.name ?? '',
      format: r.model?.format ?? '',
      profileId: r.model?.profile_id ?? 0,
    },
    snapshotAt: r.snapshot_at ?? '',
    createdAt: r.created_at ?? '',
    sequence: r.sequence ?? 0,
    context: ctx
      ? {
          phase: ctx.phase,
          recentExchanges: ctx.recent_exchanges ?? 0,
          historySummarized: ctx.history_summarized ?? false,
          snapshotSummarized: ctx.snapshot_summarized ?? false,
          estimatedInputTokens: ctx.estimated_input_tokens,
          inputBudget: ctx.input_budget,
          outputTokens: ctx.output_tokens,
          overflowRetried: ctx.overflow_retried,
        }
      : undefined,
  };
}

/** 按 id 合并、sequence 高者胜,再按 ordinal 升序(上游 merge 语义)。 */
function mergeSide(old: SideQuestion[], incoming: SideQuestion[]): SideQuestion[] {
  const byId = new Map(old.map((i) => [i.id, i]));
  for (const item of incoming) {
    if ((byId.get(item.id)?.sequence ?? -1) <= item.sequence) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => a.ordinal - b.ordinal);
}

const PHASE_LABEL: Record<string, string> = {
  preparing: '准备上下文',
  summarizing_history: '压缩历史',
  compressing_snapshot: '压缩快照',
  retrying: '重试中',
  answering: '生成回答',
};

export interface SideQuestionWorkspaceProps {
  /** 侧问父资源路径(如 /api/tasks/7/chat);null=当前会话不支持侧问 */
  parent: string | null;
  /** 面板标题里展示的会话名 */
  label?: string;
}

export default function SideQuestionWorkspace({ parent, label }: SideQuestionWorkspaceProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SideQuestion[]>([]);
  const [snapshotInfo, setSnapshotInfo] = useState<{ capturedAt: string; available: boolean; reason: string } | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const sidePath = parent ? `${parent}/side-questions` : null;
  const running = items.find((i) => i.status === 'running');
  const runningId = running?.id ?? null;
  const unsubRef = useRef<(() => void) | null>(null);

  const load = useCallback(async () => {
    if (!sidePath) return;
    try {
      const r = await api<{
        items?: unknown[];
        snapshot?: { captured_at?: string; available?: boolean; reason?: string } | null;
        snapshot_error?: string;
      }>(`${sidePath}?before=0`);
      const mapped = (Array.isArray(r.items) ? r.items : []).map(mapSide).filter((i): i is SideQuestion => i !== null);
      setItems((old) => mergeSide(old, mapped));
      setSnapshotInfo(
        r.snapshot
          ? { capturedAt: r.snapshot.captured_at ?? '', available: r.snapshot.available === true, reason: r.snapshot.reason ?? '' }
          : null,
      );
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '侧问历史加载失败');
    }
  }, [sidePath]);

  // parent 变化(切换会话)→ 重置本地状态
  useEffect(() => {
    setItems([]);
    setSnapshotInfo(null);
    setDraft('');
    setError('');
    setOpen(false);
  }, [parent]);

  // 面板打开 → 立即拉历史 + 2s 轮询兜底
  useEffect(() => {
    if (!open || !sidePath) return;
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [open, sidePath, load]);

  // 运行中请求 → SSE 命名事件 snapshot|cleared(上游监听集合);2s 轮询兜底足够自愈
  useEffect(() => {
    if (!runningId) return;
    const unsub = openSSE(
      `/api/side-questions/${runningId}/events`,
      (data, event) => {
        if (event === 'snapshot') {
          const item = mapSide(data);
          if (!item || item.id !== runningId) return;
          setItems((old) => mergeSide(old, [item]));
        } else if (event === 'cleared') {
          unsubRef.current?.();
          unsubRef.current = null;
          setItems([]);
        }
      },
      { events: ['snapshot', 'cleared'] },
    );
    unsubRef.current = unsub;
    return () => {
      unsub();
      unsubRef.current = null;
    };
  }, [runningId]);

  const ask = async () => {
    const question = draft.trim();
    if (!sidePath || !question || busy || running) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<unknown>(sidePath, {
        method: 'POST',
        body: JSON.stringify({ question, client_request_id: newRequestId() }),
      });
      const item = mapSide(r);
      if (item) setItems((old) => mergeSide(old, [item]));
      setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '侧问发送失败');
    } finally {
      setBusy(false);
      void load();
    }
  };

  const stop = async () => {
    if (!runningId) return;
    try {
      await api(`/api/side-questions/${runningId}/cancel`, { method: 'POST' });
    } catch (e) {
      setError(e instanceof Error ? e.message : '取消失败');
    }
  };

  const clearAll = async () => {
    if (!sidePath || busy) return;
    setBusy(true);
    try {
      await api(sidePath, { method: 'DELETE' });
      setItems([]);
      setSnapshotInfo(null);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '清空失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!parent}
        title={parent ? '旁路提问,不干扰主会话上下文' : '当前会话不支持侧问'}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-800"
      >
        <MessageCircleQuestion className="h-3.5 w-3.5" />
        侧问
      </button>

      <Drawer open={open} onClose={() => setOpen(false)} title={`侧问${label ? ` · ${label}` : ''}`} width="28rem">
        <div className="flex h-full flex-col">
          <div className="shrink-0 border-b border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            {snapshotInfo ? (
              snapshotInfo.available ? (
                <span>上下文快照就绪 · {snapshotInfo.capturedAt.replace('T', ' ').slice(0, 19)}</span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">快照不可用:{snapshotInfo.reason || '未知原因'}</span>
              )
            ) : (
              <span>向旁路模型提问,回答不进入主会话,也不影响探索上下文。</span>
            )}
            <button
              type="button"
              onClick={() => void clearAll()}
              disabled={busy || items.length === 0}
              className="ml-2 inline-flex items-center gap-1 text-slate-400 hover:text-slate-600 disabled:opacity-40 dark:hover:text-slate-300"
            >
              <Eraser className="h-3 w-3" />
              清空
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {items.length === 0 && (
              <div className="pt-8 text-center text-sm text-slate-400 dark:text-slate-500">
                还没有侧问。提问会带着当前任务上下文快照发给旁路模型。
              </div>
            )}
            {items.map((item) => (
              <div key={item.id} className="space-y-2">
                <div className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl bg-emerald-600 px-3 py-2 text-sm text-white">
                    {item.question}
                  </div>
                </div>
                <div className="mr-6">
                  {item.status === 'running' && !(item.answer || '').trim() ? (
                    // 尚无任何部分文本:阶段 spinner
                    <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>
                        {PHASE_LABEL[item.context?.phase ?? ''] ?? '思考中'}
                        {item.context?.estimatedInputTokens != null && ` · 约 ${item.context.estimatedInputTokens} tok`}
                      </span>
                    </div>
                  ) : (
                    // 完成态,或 running 但后端已推送部分回答 → 渐进渲染已有文本
                    // (后端每 250ms persist + SSE 推送,别把流式能力丢在 UI 里)
                    <>
                      <div className="markdown-body text-sm" data-kind="side-answer">
                        {renderMarkdown(item.answer || item.error || '(无回答)')}
                      </div>
                      {item.status === 'running' && (
                        <div className="mt-1 flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>生成中…</span>
                        </div>
                      )}
                    </>
                  )}
                  {item.status === 'failed' && item.error && (
                    <div className="mt-1 text-xs text-red-500">{item.error}</div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {error && <div className="shrink-0 px-4 pb-1 text-xs text-red-500">{error}</div>}

          <div className="shrink-0 border-t border-slate-200 p-3 dark:border-slate-800">
            <div className="flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void ask();
                  }
                }}
                rows={1}
                disabled={busy || !!running}
                aria-label="输入侧问"
                placeholder={running ? '上一个侧问进行中…' : '问点旁路问题,Enter 发送'}
                className="max-h-32 min-h-[2.25rem] flex-1 resize-y rounded-md border border-slate-300 px-2.5 py-1.5 text-sm focus:border-emerald-500 focus:outline-none disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800"
              />
              {running ? (
                <button
                  type="button"
                  onClick={() => void stop()}
                  title="取消当前侧问"
                  aria-label="取消当前侧问"
                  className="shrink-0 rounded-md bg-red-600 p-2 text-white hover:bg-red-500"
                >
                  <Square className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void ask()}
                  disabled={busy || !draft.trim()}
                  title="发送侧问"
                  aria-label="发送侧问"
                  className="shrink-0 rounded-md bg-emerald-600 p-2 text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </button>
              )}
            </div>
          </div>
        </div>
      </Drawer>
    </>
  );
}
