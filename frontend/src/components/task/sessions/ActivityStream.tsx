import { useCallback, useLayoutEffect, useRef } from 'react';
import { CircleX, Loader2, RotateCw } from 'lucide-react';
import Tooltip from '@/components/common/Tooltip';
import { parseSessionKey } from '@/lib/activityMerge';
import { useSessionsStore, type SessionMeta } from '@/stores/useSessionsStore';
import type { Activity } from '@/lib/types';
import ActivityItem from './ActivityItem';
import IntentControls from './IntentControls';
import SideQuestionWorkspace from '@/components/chat/SideQuestionWorkspace';

// 右侧消息流(语义对照上游 transcript 区):
// - 头部:会话名 / 实时状态 / token 用量 / 侧问入口 / worker 意图控制
// - 正文:倒序分页(顶部附近自动翻上一页),活动行渲染走 ActivityItem
// - 自动滚动:贴底跟随新帧;向上翻阅时不再强制回底
// - worker 会话把意图目标作为首条右对齐气泡(seq=-1 排在真实活动之前)

/** 距顶多近触发翻上一页 */
const LOAD_EARLIER_AT = 80;

function sessionTitle(key: string): string {
  const parts = parseSessionKey(key);
  if (parts.kind === 'main') return `主会话 #${(parts.seg ?? 0) + 1}`;
  if (parts.kind === 'plan') return '计划 / 目标 Agent';
  if (parts.kind === 'intent') return `Worker #${parts.intentId}`;
  return key;
}

/**
 * token 用量轻汇总:已完成轮(kind=result,服务端已汇总)求和;
 * 最后一轮未出 result 时补上其最新的 usage 快照(不与 result 重复计数)。
 */
function tokenTotals(items: Activity[]): { input: number; output: number; cache: number; any: boolean } {
  let input = 0;
  let output = 0;
  let cache = 0;
  let lastUsage: Activity | null = null;
  for (const a of items) {
    if (a.kind === 'result') {
      lastUsage = null;
      input += a.inputTokens ?? 0;
      output += a.outputTokens ?? 0;
      cache += (a.cacheReadTokens ?? 0) + (a.cacheWriteTokens ?? 0);
    } else if (a.kind === 'usage') {
      lastUsage = a;
    }
  }
  if (lastUsage) {
    input += lastUsage.inputTokens ?? 0;
    output += lastUsage.outputTokens ?? 0;
    cache += (lastUsage.cacheReadTokens ?? 0) + (lastUsage.cacheWriteTokens ?? 0);
  }
  return { input, output, cache, any: input + output + cache > 0 };
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export default function ActivityStream({ taskId }: { taskId: string }) {
  const activeKey = useSessionsStore((s) => s.activeKey);
  const sessions = useSessionsStore((s) => s.sessions);
  const intents = useSessionsStore((s) => s.intents);
  const sseLive = useSessionsStore((s) => s.sseLive);
  const metaFor = useSessionsStore((s) => s.meta[activeKey]);
  const loadHistory = useSessionsStore((s) => s.loadHistory);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  const activeMeta: SessionMeta = metaFor ?? {
    loaded: false,
    loading: false,
    loadingMore: false,
    hasMore: false,
    earliestSeq: 0,
    unread: 0,
    lastTs: '',
  };

  // 会话键 → 该会话的活动(活动本体在 store 分树,这里按键取视图)
  const items: Activity[] = (() => {
    const parts = parseSessionKey(activeKey);
    if (parts.kind === 'main') return sessions.main.filter((a) => (a.mainSeg ?? 0) === (parts.seg ?? 0));
    if (parts.kind === 'plan') return sessions.plan;
    if (parts.kind === 'intent') return sessions.intents[parts.intentId ?? ''] ?? [];
    if (parts.kind === 'system') return sessions.system;
    return sessions.unknown;
  })();

  // worker 会话:意图目标作为首条气泡(seq=-1 排在任何真实活动前)
  const activeIntent = parseSessionKey(activeKey).kind === 'intent' ? intents.find((n) => n.id === parseSessionKey(activeKey).intentId) : undefined;
  const intentLead: Activity | null = activeIntent
    ? {
        seq: -1,
        worker: items[0]?.worker ?? activeIntent.id,
        ts: activeIntent.ts,
        kind: 'intent',
        summary: (() => {
          const raw = activeIntent.payload.trim();
          try {
            const p = JSON.parse(raw) as { summary?: unknown };
            if (p && typeof p.summary === 'string' && p.summary.trim()) return p.summary;
          } catch {
            /* 非 JSON 原样 */
          }
          return raw || `意图 #${activeIntent.id}`;
        })(),
        sourceTaskId: activeIntent.sourceTaskId,
        inherited: activeIntent.inherited,
      }
    : null;
  const activity = intentLead ? [intentLead, ...items] : items;

  const loadEarlier = useCallback(() => {
    const meta = useSessionsStore.getState().meta[useSessionsStore.getState().activeKey];
    if (!meta || !meta.hasMore || !meta.earliestSeq || meta.loadingMore) return;
    void loadHistory(useSessionsStore.getState().activeKey, meta.earliestSeq);
  }, [loadHistory]);

  const onScroll = () => {
    const vp = viewportRef.current;
    if (!vp) return;
    atBottomRef.current = vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 60;
    if (vp.scrollTop <= LOAD_EARLIER_AT) loadEarlier();
  };

  // 切会话 → 跳到最新底部
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (vp) {
      vp.scrollTop = vp.scrollHeight;
      atBottomRef.current = true;
    }
  }, [activeKey]);

  // 新活动 → 仅当用户贴底时跟随
  useLayoutEffect(() => {
    if (!atBottomRef.current) return;
    const vp = viewportRef.current;
    if (vp) vp.scrollTop = vp.scrollHeight;
  }, [activity.length, activeKey]);

  const tokens = tokenTotals(items);
  const isWorker = parseSessionKey(activeKey).kind === 'intent';
  const sideParent = isWorker
    ? `/api/tasks/${taskId}/intents/${parseSessionKey(activeKey).intentId}`
    : `/api/tasks/${taskId}/chat`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* 头部 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <span className="min-w-0 truncate text-sm font-medium">{sessionTitle(activeKey)}</span>
        {activeIntent?.inherited && activeIntent.sourceTaskId && (
          <span className="shrink-0 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] text-slate-500 dark:border-slate-600 dark:text-slate-400">
            继承自任务 {activeIntent.sourceTaskId}
          </span>
        )}
        {sseLive ? (
          <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
            <span className="h-1 w-1 animate-pulse rounded-full bg-blue-500" />
            实时
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
            断开重连中
          </span>
        )}
        {activeMeta.hasMore && (
          <Tooltip label="上方还有更早的历史,向上滚动加载">
            <span className="text-[10px] text-slate-400 dark:text-slate-500">有更早历史</span>
          </Tooltip>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
          {tokens.any && (
            <Tooltip label={`输入 ${tokens.input} · 输出 ${tokens.output} · 缓存 ${tokens.cache} tokens`}>
              <span className="tabular-nums">
                {fmtTokens(tokens.input)}入 / {fmtTokens(tokens.output)}出 / {fmtTokens(tokens.cache)}缓存
              </span>
            </Tooltip>
          )}
          {activeIntent && <IntentControls intent={activeIntent} />}
          <SideQuestionWorkspace parent={sideParent} label={sessionTitle(activeKey)} />
        </div>
      </div>

      {/* 活动列表 */}
      <div ref={viewportRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {activeMeta.loadingMore && (
          <div className="flex items-center justify-center gap-2 pb-2 text-xs text-slate-400 dark:text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            加载更早历史…
          </div>
        )}
        {activeMeta.loading && !activeMeta.loaded ? (
          <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            加载会话历史…
          </div>
        ) : activeMeta.error ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-red-500">
            <CircleX className="h-3.5 w-3.5" />
            历史加载失败:{activeMeta.error}
            <button
              type="button"
              onClick={() => void loadHistory(activeKey)}
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <RotateCw className="h-3 w-3" />
              重试
            </button>
          </div>
        ) : activity.length === 0 ? (
          <div className="pt-6 text-center text-sm text-slate-500 dark:text-slate-400">
            {parseSessionKey(activeKey).kind === 'main' ? '向主 Agent 发送消息开始对话' : '这个会话还没有活动记录。'}
          </div>
        ) : (
          <div className="space-y-2.5">
            {activity.map((a) => (
              <ActivityItem key={`${a.seq}-${a.kind}`} a={a} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
