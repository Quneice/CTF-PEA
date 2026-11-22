import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  Bug,
  ChevronRight,
  Compass,
  Flag,
  FlaskConical,
  Layers,
  Lightbulb,
  Pause,
  Play,
  Target,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import { useBroadcastStore, type NodeAsset } from '@/stores/useBroadcastStore';
import type { ExploreNode } from '@/lib/types';

// 播报板 tab:任务探索节点的时间轴流水(up:detail/_tabs/broadcast-tab.tsx 桌面化)。
// 直播位(第 1 页 + 最新在前)每 8s 轮询刷新并标「新」;翻页/筛选后只累计未读数不动列表。

const POLL_MS = 8000;
const PAGE_SIZES = [20, 50, 100];

type KindMeta = { label: string; icon: LucideIcon; dot: string; chip: string };

// 播报流水视角的类型元数据(上游 KIND_META 语义,文案中文硬编码)
const KIND_META: Record<string, KindMeta> = {
  begin: { label: '起点', icon: Flag, dot: 'bg-slate-500', chip: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  task: { label: '根任务', icon: Flag, dot: 'bg-slate-500', chip: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  goal: { label: '目标', icon: Target, dot: 'bg-emerald-500', chip: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  intent: { label: '意图', icon: Compass, dot: 'bg-blue-500', chip: 'bg-blue-500/15 text-blue-600 dark:text-blue-400' },
  fact: { label: '事实', icon: FlaskConical, dot: 'bg-amber-500', chip: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  finding: { label: '漏洞', icon: Bug, dot: 'bg-rose-500', chip: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  hint: { label: '提示', icon: Lightbulb, dot: 'bg-violet-500', chip: 'bg-violet-500/15 text-violet-600 dark:text-violet-400' },
  digest: { label: '压缩', icon: Layers, dot: 'bg-teal-500', chip: 'bg-teal-500/15 text-teal-600 dark:text-teal-400' },
};

// 可筛选的类型;起点(fact/state=origin)跟着「事实」一起过滤
const FILTER_KINDS = ['goal', 'intent', 'fact', 'finding', 'hint', 'digest'] as const;

const REL_LABEL: Record<string, string> = {
  spawns: '派生',
  derived_from: '意图链',
  yields: '产出',
  proves: '证明',
  covers: '压缩',
};

const STATE_META: Record<string, Record<string, { label: string; cls: string; dot: string }>> = {
  fact: {
    origin: { label: '起点', cls: 'text-slate-600 dark:text-slate-300 bg-slate-500/15', dot: 'bg-slate-500' },
    confirmed: { label: '已确认', cls: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/15', dot: 'bg-emerald-500' },
    dismissed: { label: '已否定', cls: 'text-slate-600 dark:text-slate-300 bg-slate-500/15', dot: 'bg-slate-400' },
  },
  finding: {
    confirmed: { label: '已确认', cls: 'text-red-600 dark:text-red-400 bg-red-500/15', dot: 'bg-red-500' },
    dismissed: { label: '已排除', cls: 'text-slate-600 dark:text-slate-300 bg-slate-500/15', dot: 'bg-slate-400' },
  },
  hint: {
    active: { label: '待采纳', cls: 'text-violet-600 dark:text-violet-400 bg-violet-500/15', dot: 'bg-violet-500' },
    consumed: { label: '已采纳', cls: 'text-slate-600 dark:text-slate-300 bg-slate-500/15', dot: 'bg-slate-400' },
  },
  digest: {
    active: { label: '生效中', cls: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/15', dot: 'bg-emerald-500' },
    superseded: { label: '已替代', cls: 'text-slate-600 dark:text-slate-300 bg-slate-500/15', dot: 'bg-slate-400' },
  },
};

/** 任务根是 state=origin 的 fact,播报里读作「起点」。 */
function viewKind(n: ExploreNode): string {
  return n.kind === 'fact' && n.state === 'origin' ? 'begin' : n.kind;
}

const SUMMARY_FIELDS: Record<string, string[]> = {
  begin: ['summary', 'description'],
  task: ['summary', 'description'],
  goal: ['text'],
  intent: ['summary'],
  fact: ['summary'],
  finding: ['name', 'summary'],
  hint: ['text', 'summary'],
  digest: ['body', 'summary'],
};

/** payload 是 JSON 时取语义字段做摘要,非 JSON 原样播报。 */
function summaryOf(n: ExploreNode): string {
  const raw = n.payload ?? '';
  if (!raw.trim()) return '';
  for (const field of SUMMARY_FIELDS[viewKind(n)] ?? []) {
    try {
      const obj: unknown = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        const v = (obj as Record<string, unknown>)[field];
        if (typeof v === 'string' && v.trim()) return v;
      }
    } catch {
      return raw;
    }
  }
  return raw;
}

function prettyPayload(raw: string | undefined): string {
  if (!raw?.trim()) return '(无 payload)';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function relTime(ts: number, now: number): string {
  if (!now || !ts) return '';
  const sec = Math.max(0, (now - ts) / 1000);
  if (sec < 60) return '刚刚';
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  return `${Math.floor(sec / 86400)} 天前`;
}

const dayFmt = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
const clockFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function KindChip({ kind }: { kind: string }) {
  const meta = KIND_META[kind] ?? KIND_META.fact;
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${meta.chip}`}>{meta.label}</span>;
}

function StateBadge({ node }: { node: ExploreNode }) {
  const meta = STATE_META[node.kind]?.[node.state];
  if (!meta) return null;
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${meta.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      {meta.label}
    </span>
  );
}

function AssetList({ assets }: { assets: NodeAsset[] }) {
  if (!assets || assets.length === 0) return null;
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">涉及资产 · {assets.length}</div>
      <ul className="flex flex-wrap gap-1.5">
        {assets.map((a) => (
          <li
            key={a.id}
            title={`${a.type} · ${a.label}`}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800"
          >
            <span className="shrink-0 rounded bg-slate-100 px-1 text-[10px] text-slate-500 dark:bg-slate-700 dark:text-slate-400">
              {a.type}
            </span>
            <code className="truncate font-mono text-xs">{a.label}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 上下游节点行:refs 已带邻居全量数据,只做名片式展示,不额外请求。 */
function RelatedList({
  title,
  rows,
  refs,
}: {
  title: string;
  rows: { rel: string; id: string }[];
  refs: Record<string, ExploreNode>;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">{title}</div>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const node = refs[row.id];
          return (
            <li key={`${row.rel}-${row.id}`} className="flex min-w-0 items-center gap-2 text-xs">
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-slate-500 dark:bg-slate-700 dark:text-slate-400">
                {REL_LABEL[row.rel] ?? row.rel}
              </span>
              {node ? (
                <span className="flex min-w-0 items-center gap-2">
                  <KindChip kind={viewKind(node)} />
                  <span className="truncate">{summaryOf(node) || `节点 #${node.id}`}</span>
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">节点 #{row.id}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function BroadcastRow({
  node,
  edges,
  refs,
  assets,
  now,
  fresh,
}: {
  node: ExploreNode;
  edges: { src: string; dst: string; rel: string }[];
  refs: Record<string, ExploreNode>;
  assets: Record<string, NodeAsset[]>;
  now: number;
  fresh: boolean;
}) {
  const [open, setOpen] = useState(false);
  const kind = viewKind(node);
  const meta = KIND_META[kind] ?? KIND_META.fact;
  const Icon = meta.icon;
  const ts = Date.parse(node.ts);
  const summary = summaryOf(node);
  const upstream = edges.filter((e) => e.dst === node.id).map((e) => ({ rel: e.rel, id: e.src }));
  const downstream = edges.filter((e) => e.src === node.id).map((e) => ({ rel: e.rel, id: e.dst }));

  return (
    <div className={`relative grid grid-cols-[4.5rem_1.75rem_1fr] gap-x-2 ${fresh ? 'bg-emerald-500/5' : ''}`}>
      {/* 时间列 */}
      <div className="py-3 text-right text-xs text-slate-500 tabular-nums dark:text-slate-400">
        <div>{Number.isNaN(ts) ? '--:--:--' : clockFmt.format(ts)}</div>
        <div className="text-[11px] opacity-70">{relTime(ts, now)}</div>
      </div>
      {/* 时间轴:竖线 + 类型圆点 */}
      <div className="relative flex justify-center">
        <span className="absolute inset-y-0 w-px bg-slate-200 dark:bg-slate-700" />
        <span className={`relative mt-3.5 flex h-6 w-6 items-center justify-center rounded-full text-white ring-4 ring-white dark:ring-slate-900 ${meta.dot}`}>
          <Icon className="h-3.5 w-3.5" />
        </span>
      </div>
      {/* 内容列 */}
      <div className="min-w-0 border-b border-slate-100 py-3 pr-1 last:border-b-0 dark:border-slate-800">
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full min-w-0 items-start gap-2 text-left">
          <ChevronRight
            className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <KindChip kind={kind} />
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500 dark:bg-slate-700 dark:text-slate-400">
                #{node.id}
              </code>
              <StateBadge node={node} />
              {node.priority > 0 && (kind === 'goal' || kind === 'intent') && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-700 dark:text-slate-400">
                  P{node.priority}
                </span>
              )}
              {fresh && <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">新</span>}
              <span className="ml-auto shrink-0 text-xs text-slate-500 dark:text-slate-400">{node.origin || 'system'}</span>
            </div>
            <p className={`mt-1 text-sm ${!open ? 'line-clamp-2' : ''}`}>{summary || `节点 #${node.id}`}</p>
          </div>
        </button>

        {open && (
          <div className="ml-5 mt-2 flex flex-col gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span>
                节点 <code className="font-mono">#{node.id}</code>
              </span>
              <span>类型 {meta.label}</span>
              <span>来源 {node.origin || 'system'}</span>
              <span>{Number.isNaN(ts) ? node.ts : new Date(ts).toLocaleString('zh-CN')}</span>
            </div>
            {node.state === 'deleted' && node.deleteReason && (
              <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs">
                <span className="font-medium text-red-500">删除原因</span>
                <span className="ml-2 break-words text-slate-500 dark:text-slate-400">{node.deleteReason}</span>
              </div>
            )}
            <AssetList assets={assets[node.id] ?? []} />
            {(upstream.length > 0 || downstream.length > 0) && (
              <div className="flex flex-col gap-3 sm:flex-row">
                <RelatedList title="上游 · 由此而来" rows={upstream} refs={refs} />
                <RelatedList title="下游 · 由此产生" rows={downstream} refs={refs} />
              </div>
            )}
            <div>
              <div className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">payload</div>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-900">
                {prettyPayload(node.payload)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function BroadcastTab({ taskId }: { taskId: string }) {
  const { items, edges, refs, assets, total, page, size, order, kinds, q, error, load } = useBroadcastStore();
  const [queryInput, setQueryInput] = useState(q);
  const [live, setLive] = useState(true);
  const [now, setNow] = useState(0);

  // 直播位 = 第 1 页 + 最新在前:每轮刷新列表并标「新」;其它位置轮询只累计未读
  const atLive = page === 1 && order === 'desc';
  const [seenIds, setSeenIds] = useState<Set<string>>(() => new Set());
  const [freshIds, setFreshIds] = useState<Set<string>>(() => new Set());
  const [baseline, setBaseline] = useState<number | null>(null);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // 初次挂载/换任务:拉第一屏
  useEffect(() => {
    void load({ taskId, page: 1, size: 20 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  // 轮询(8s,upstream POLL_MS):store 会沿用当前 kinds/q/order(见 useBroadcastStore.load),
  // 直播位整页刷新;翻页/筛选位置也轮询,但列表不动、只累计未读。
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      const cur = useBroadcastStore.getState();
      void load({ taskId, page: cur.page, size: cur.size });
    }, POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, live]);

  // 换任务/筛选/排序 = 换了一条播报流:清掉「新」标记与未读基线(翻页不算换流)
  const stream = `${taskId}|${kinds.join(',')}|${q}|${order}`;
  const prevStreamRef = useRef(stream);
  useEffect(() => {
    if (prevStreamRef.current === stream) return;
    prevStreamRef.current = stream;
    setSeenIds(new Set());
    setFreshIds(new Set());
    setBaseline(null);
    setPending(0);
  }, [stream]);

  // 直播位每轮对比 seen → fresh;非直播位只算未读差值
  useEffect(() => {
    if (atLive) {
      setFreshIds(seenIds.size === 0 ? new Set() : new Set(items.filter((n) => !seenIds.has(n.id)).map((n) => n.id)));
      setSeenIds(new Set(items.map((n) => n.id)));
      setBaseline(total);
      setPending(0);
    } else if (baseline != null) {
      setPending(Math.max(0, total - baseline));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, total, atLive]);

  const toggleKind = (kind: string) => {
    const next = kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind];
    void load({ taskId, page: 1, size, kinds: next });
  };

  const backToLive = () => {
    setPending(0);
    void load({ taskId, page: 1, size, order: 'desc' });
  };

  const pageCount = Math.max(1, Math.ceil(total / size));
  const start = total === 0 ? 0 : (page - 1) * size + 1;
  const end = (page - 1) * size + items.length;

  // 按天分组:播报流按日期断行
  const groups = useMemo(() => {
    const out: { day: string; rows: ExploreNode[] }[] = [];
    for (const node of items) {
      const ts = Date.parse(node.ts);
      const day = Number.isNaN(ts) ? '未知日期' : dayFmt.format(ts);
      const last = out[out.length - 1];
      if (last && last.day === day) last.rows.push(node);
      else out.push({ day, rows: [node] });
    }
    return out;
  }, [items]);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* 工具条:搜索 / 类型筛选 / 排序 / 直播开关 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <div className="w-full sm:w-64">
          <DebouncedSearch
            value={queryInput}
            onChange={setQueryInput}
            onSearch={(v) => void load({ taskId, page: 1, size, q: v })}
            placeholder="搜索内容 / 来源 / 节点 id"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {FILTER_KINDS.map((kind) => {
            const meta = KIND_META[kind];
            const active = kinds.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                onClick={() => toggleKind(kind)}
                aria-pressed={active}
                className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors ${
                  active ? meta.chip : 'border-transparent text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                }`}
              >
                {meta.label}
              </button>
            );
          })}
          {kinds.length > 0 && (
            <button
              type="button"
              className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              onClick={() => void load({ taskId, page: 1, size, kinds: [] })}
            >
              清除
            </button>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700"
            onClick={() => void load({ taskId, page: 1, size, order: order === 'desc' ? 'asc' : 'desc' })}
            aria-label={order === 'desc' ? '当前最新在前,点击改为最早在前' : '当前最早在前,点击改为最新在前'}
          >
            {order === 'desc' ? <ArrowDown className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
            {order === 'desc' ? '最新在前' : '最早在前'}
          </button>
          <button
            type="button"
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs ${
              live
                ? 'border border-slate-300 dark:border-slate-700'
                : 'bg-emerald-600 text-white hover:bg-emerald-500'
            }`}
            onClick={() => setLive((v) => !v)}
            aria-label={live ? '自动刷新中,点击暂停' : '已暂停,点击恢复'}
          >
            {live ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {live ? '自动刷新' : '已暂停'}
          </button>
        </div>
      </div>

      {/* 离开直播位时的未读提示 */}
      {!atLive && pending > 0 && (
        <button
          type="button"
          onClick={backToLive}
          className="flex w-full items-center justify-center gap-1.5 border-b border-slate-200 bg-emerald-500/10 py-1.5 text-xs font-medium text-emerald-600 hover:bg-emerald-500/15 dark:border-slate-800 dark:text-emerald-400"
        >
          <ArrowUpToLine className="h-3.5 w-3.5" />
          {pending > 99 ? '99+' : pending} 条新播报 · 回到最新
        </button>
      )}

      {/* 播报流 */}
      <div className="min-h-0 flex-1 overflow-auto px-4">
        {error && items.length === 0 ? (
          <p className="py-10 text-center text-sm text-red-500">加载失败:{error}</p>
        ) : items.length === 0 ? (
          <EmptyState
            title={q || kinds.length > 0 ? '没有符合条件的播报。' : '这个任务还没有产生探索节点。'}
            hint={q || kinds.length > 0 ? '试试放宽搜索或清除类型筛选。' : '任务推进后,目标/意图/事实/漏洞会按时间流水播报在这里。'}
          />
        ) : (
          groups.map((group) => (
            <div key={group.day}>
              <div className="py-2 pl-[6.25rem] text-xs font-medium text-slate-500 dark:text-slate-400">{group.day}</div>
              {group.rows.map((node) => (
                <BroadcastRow
                  key={node.id}
                  node={node}
                  edges={edges}
                  refs={refs}
                  assets={assets}
                  now={now}
                  fresh={freshIds.has(node.id)}
                />
              ))}
            </div>
          ))
        )}
      </div>

      {/* 底部分页 */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <div className="w-28">
          <Select
            value={String(size)}
            onChange={(v) => void load({ taskId, page: 1, size: Number(v) })}
            options={PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} / 页` }))}
          />
        </div>
        <span className="tabular-nums">
          {start}–{end} / {total}
        </span>
        <div className="ml-auto">
          <Pagination page={page} totalPages={pageCount} onPage={(p) => void load({ taskId, page: p, size })} />
        </div>
      </div>
    </div>
  );
}
