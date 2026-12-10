import {
  Bot,
  CircleCheck,
  CircleSlash,
  CircleX,
  Clock,
  History,
  ListTree,
  Loader2,
  Pause,
  Plus,
  Radio,
  RotateCw,
  ZapOff,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import Tooltip from '@/components/common/Tooltip';
import { useSessionsStore, type IntentNode } from '@/stores/useSessionsStore';
import IntentControls from './IntentControls';

// 左侧会话树(语义对照上游 sessions 列表,桌面版四组):
// 主会话(分段列表 + 新建会话)/ 计划 / Workers(意图子会话,带状态图标/未读/控制)
// 顶部:实时流连接状态(sseLive)+ 未读合计。空分段回退 Phase 1 文案(外壳测试锚定)。

const INTENT_STATE_META: Record<string, { label: string; icon: LucideIcon; cls: string; spin?: boolean }> = {
  running: { label: '执行中', icon: Loader2, cls: 'text-blue-500', spin: true },
  paused: { label: '已暂停', icon: Pause, cls: 'text-amber-500' },
  open: { label: '待领取', icon: Clock, cls: 'text-slate-400 dark:text-slate-500' },
  done: { label: '完成', icon: CircleCheck, cls: 'text-emerald-500' },
  stopped: { label: '已停止', icon: CircleSlash, cls: 'text-amber-500' },
  blocked: { label: '出错', icon: CircleX, cls: 'text-red-500' },
  exhausted: { label: '步数耗尽', icon: ZapOff, cls: 'text-violet-500' },
  deleted: { label: '已删除', icon: CircleSlash, cls: 'text-slate-400 dark:text-slate-500' },
};

function intentTitle(n: IntentNode): string {
  const raw = (n.payload ?? '').trim();
  if (!raw) return `意图 #${n.id}`;
  try {
    const p = JSON.parse(raw) as { summary?: unknown };
    if (p && typeof p.summary === 'string' && p.summary.trim()) return p.summary;
  } catch {
    return raw;
  }
  return `意图 #${n.id}`;
}

function GroupHeader({ icon: Icon, label, extra }: { icon: LucideIcon; label: string; extra?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-slate-400 dark:text-slate-500">
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="shrink-0">{label}</span>
      {extra && <span className="ml-auto shrink-0">{extra}</span>}
    </div>
  );
}

function TreeRow({
  active,
  unread,
  live,
  onClick,
  children,
}: {
  active: boolean;
  unread?: number;
  live?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`group/row flex w-full items-center rounded-md pr-1 transition-colors ${
        active ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
      }`}
    >
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-sm">
        {children}
      </button>
      {!active && unread ? (
        <span className="mr-1 inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-blue-500/15 px-1 text-[10px] font-medium tabular-nums text-blue-600 dark:text-blue-400">
          {unread > 99 ? '99+' : unread}
        </span>
      ) : null}
      {live && (
        <span className="mr-1 inline-flex shrink-0 items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
          <span className="h-1 w-1 animate-pulse rounded-full bg-blue-500" />
          直播
        </span>
      )}
    </div>
  );
}

export default function SessionTree() {
  const activeKey = useSessionsStore((s) => s.activeKey);
  const mainSegs = useSessionsStore((s) => s.mainSegs);
  const currentSeg = useSessionsStore((s) => s.currentSeg);
  const meta = useSessionsStore((s) => s.meta);
  const intents = useSessionsStore((s) => s.intents);
  const sseLive = useSessionsStore((s) => s.sseLive);
  const creatingMain = useSessionsStore((s) => s.creatingMain);
  const select = useSessionsStore((s) => s.select);
  const newMainSession = useSessionsStore((s) => s.newMainSession);

  const metas = Object.values(meta);
  const hiddenUnread = metas.reduce((sum, m) => sum + m.unread, 0);

  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="shrink-0 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
            <ListTree className="h-3.5 w-3.5" />
            会话树
          </span>
          {sseLive ? (
            <Tooltip label="实时流已连接,新活动自动推送">
              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-500">
                <span className="h-1 w-1 animate-pulse rounded-full bg-emerald-500" />
                实时
              </span>
            </Tooltip>
          ) : (
            <Tooltip label="实时流断开,自动重连中;历史不丢">
              <span className="inline-flex items-center gap-1 text-[10px] text-amber-500">
                <RotateCw className="h-3 w-3" />
                重连中
              </span>
            </Tooltip>
          )}
        </div>
        {hiddenUnread > 0 && (
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">未读活动合计 {hiddenUnread}</div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {/* 主会话分段 */}
        <div>
          <GroupHeader
            icon={Bot}
            label="主会话"
            extra={
              <button
                type="button"
                onClick={() => void newMainSession()}
                disabled={creatingMain}
                title="新建会话分段:主 Agent 上下文清零,图谱/资产/目标保留"
                className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              >
                {creatingMain ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                新建
              </button>
            }
          />
          {mainSegs.length === 0 ? (
            <div className="px-2 py-1 text-xs text-slate-500 dark:text-slate-400">还没有会话分段,发起对话后自动创建。</div>
          ) : (
            mainSegs.map((m) => (
              <TreeRow
                key={m.seq}
                active={activeKey === `main:${m.seq}`}
                unread={meta[`main:${m.seq}`]?.unread}
                onClick={() => select(`main:${m.seq}`)}
              >
                <span className="min-w-0 flex-1 truncate">主会话 #{m.seq + 1}</span>
                {m.seq === currentSeg && (
                  <span className="shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                    当前
                  </span>
                )}
              </TreeRow>
            ))
          )}
        </div>

        {/* 计划会话 */}
        <div>
          <GroupHeader icon={History} label="计划" />
          <TreeRow active={activeKey === 'plan'} unread={meta['plan']?.unread} onClick={() => select('plan')}>
            <span className="min-w-0 flex-1 truncate">计划 / 目标 Agent</span>
          </TreeRow>
        </div>

        {/* Workers(意图子会话) */}
        <div>
          <GroupHeader icon={Radio} label="Workers" />
          {intents.length === 0 ? (
            <div className="px-2 py-1 text-xs text-slate-500 dark:text-slate-400">还没有派生的 Worker 意图。</div>
          ) : (
            intents.map((n) => {
              const st = INTENT_STATE_META[n.state] ?? {
                label: n.state || '未知',
                icon: Clock,
                cls: 'text-slate-400 dark:text-slate-500',
              };
              const StIcon = st.icon;
              return (
                <TreeRow
                  key={n.id}
                  active={activeKey === `intent:${n.id}`}
                  unread={meta[`intent:${n.id}`]?.unread}
                  onClick={() => select(`intent:${n.id}`)}
                >
                  <StIcon
                    className={`h-3.5 w-3.5 shrink-0 ${st.cls} ${st.spin ? 'animate-spin' : ''}`}
                    aria-label={st.label}
                  />
                  <code className="shrink-0 rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                    #{n.id}
                  </code>
                  <span
                    className={`min-w-0 flex-1 truncate ${n.state === 'deleted' ? 'text-slate-400 line-through dark:text-slate-500' : ''}`}
                    title={intentTitle(n)}
                  >
                    {intentTitle(n)}
                  </span>
                  {n.inherited && (
                    <span className="shrink-0 rounded border border-slate-300 px-1 text-[10px] text-slate-400 dark:border-slate-600">
                      继承
                    </span>
                  )}
                  <IntentControls intent={n} compact />
                </TreeRow>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
