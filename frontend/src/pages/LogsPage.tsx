import { useEffect, useMemo, useRef } from 'react';
import { Eraser, Pause, Play, ScrollText } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import { filterLines, logCounts, useLogsStore, type LevelFilter } from '@/stores/useLogsStore';

// 服务日志页(对照 up:web/src/app/(main)/system/logs/page.tsx,274 行,语义对照不抄代码):
// - 实时 tail:SSE GET /api/logs/stream(环形缓冲 3000 行,超限截头部;暂停是 UI 层 ——
//   缓冲继续收帧、恢复后按暂停时最后 seq 续拉,见 useLogsStore)
// - 工具条:关键字过滤(匹配 text/tag)/ 级别过滤 / 暂停恢复 / 清屏 / 计数徽标 / 连接状态
// - 历史向上翻页:GET /api/logs/history?before=<最小 db_id>(&limit=200),顶部按钮触发
const LEVELS: { value: LevelFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'info', label: 'info' },
  { value: 'warn', label: 'warn' },
  { value: 'error', label: 'error' },
];

const LEVEL_TONE: Record<string, string> = {
  info: 'text-slate-600 dark:text-slate-300',
  warn: 'text-amber-600 dark:text-amber-400',
  error: 'text-red-600 dark:text-red-400',
};

const LEVEL_DOT: Record<string, string> = {
  info: 'bg-slate-400 dark:bg-slate-500',
  warn: 'bg-amber-500',
  error: 'bg-red-500',
};

function fmtTime(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function LogsPage() {
  const lines = useLogsStore((s) => s.lines);
  const visibleLines = useLogsStore((s) => s.visibleLines);
  const paused = useLogsStore((s) => s.paused);
  const live = useLogsStore((s) => s.live);
  const loadingHistory = useLogsStore((s) => s.loadingHistory);
  const hasMore = useLogsStore((s) => s.hasMore);
  const q = useLogsStore((s) => s.q);
  const level = useLogsStore((s) => s.level);
  const error = useLogsStore((s) => s.error);
  const open = useLogsStore((s) => s.open);
  const close = useLogsStore((s) => s.close);
  const pause = useLogsStore((s) => s.pause);
  const resume = useLogsStore((s) => s.resume);
  const clear = useLogsStore((s) => s.clear);
  const loadHistory = useLogsStore((s) => s.loadHistory);
  const setQ = useLogsStore((s) => s.setQ);
  const setLevel = useLogsStore((s) => s.setLevel);

  // 暂停时渲染冻结快照,未暂停渲染环形缓冲(缓冲继续收帧)
  const display = paused ? visibleLines : lines;
  const filtered = useMemo(() => filterLines(display, q, level), [display, q, level]);
  const counts = useMemo(() => logCounts(display), [display]);

  const stick = useRef(true);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    open();
    return () => close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (stick.current && !paused) bottom.current?.scrollIntoView({ block: 'end' });
  }, [filtered, paused]);

  return (
    <div className="flex h-full flex-col gap-3 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-slate-800 dark:text-slate-100">
            <ScrollText className="size-4 text-emerald-600 dark:text-emerald-400" /> 服务日志
          </h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">后端实时日志(SSE tail,内存保留最近 3000 行;更早的从数据库翻页)</p>
        </div>
        <span className={`flex items-center gap-1.5 text-xs ${live ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'}`}>
          <span className={`size-1.5 rounded-full ${live ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`} />
          {live ? '实时' : '已断开'}
        </span>
      </div>

      {/* 工具条 */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input h-8 max-w-xs py-1 text-sm"
          placeholder="过滤关键字(消息 / 标签)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="flex gap-1">
          {LEVELS.map((lv) => (
            <button
              key={lv.value}
              type="button"
              className={`h-8 rounded-md px-2.5 text-sm ${
                level === lv.value
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
              onClick={() => setLevel(lv.value)}
            >
              {lv.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`flex h-8 items-center gap-1 rounded-md px-2.5 text-sm ${
            paused
              ? 'bg-amber-500 text-white hover:bg-amber-400'
              : 'border border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
          onClick={() => (paused ? void resume() : pause())}
        >
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? '恢复' : '暂停'}
        </button>
        <button
          type="button"
          className="flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={clear}
        >
          <Eraser className="size-3.5" /> 清屏
        </button>
        <span className="ml-auto flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
          <span className="tabular-nums">{counts.total} 行</span>
          <span className="tabular-nums text-amber-600 dark:text-amber-400">{counts.warn} warn</span>
          <span className="tabular-nums text-red-600 dark:text-red-400">{counts.error} error</span>
          {paused && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">已暂停 · 后台仍在缓冲</span>}
        </span>
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 日志区 */}
      <div
        className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200 bg-white p-2 font-mono text-xs leading-relaxed dark:border-slate-800 dark:bg-slate-900"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {/* 历史回溯入口常显(hasMore 初始 true);服务端回 has_more=false 后禁用 */}
        <div className="flex justify-center py-2">
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={loadingHistory || !hasMore}
            onClick={() => void loadHistory()}
          >
            {loadingHistory ? '加载中…' : hasMore ? '加载更早日志' : '没有更早日志'}
          </button>
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title="暂无日志"
            hint={display.length > 0 ? '当前过滤条件下没有匹配行' : '后端产生日志后会实时推送到这里'}
          />
        ) : (
          filtered.map((l) => {
            // server 写行时 text 已含 [tag] 前缀;展示时剥掉避免重复
            const body = l.tag && l.text.startsWith(`[${l.tag}]`) ? l.text.slice(l.tag.length + 2).trimStart() : l.text;
            return (
              <div key={`${l.seq}-${l.db_id ?? 0}`} className="flex items-start gap-2 px-1 py-0.5 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${LEVEL_DOT[l.level] ?? LEVEL_DOT.info}`} />
                <span className="shrink-0 tabular-nums text-slate-400 dark:text-slate-500">{fmtTime(l.ts)}</span>
                {l.tag && <span className="shrink-0 rounded bg-slate-100 px-1 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">{l.tag}</span>}
                <span className={`min-w-0 whitespace-pre-wrap break-words ${LEVEL_TONE[l.level] ?? LEVEL_TONE.info}`}>{body}</span>
              </div>
            );
          })
        )}
        <div ref={bottom} />
      </div>
    </div>
  );
}
