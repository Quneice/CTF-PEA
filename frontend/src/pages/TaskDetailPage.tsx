import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Bot, Bug, ListTree, Pause, Play, Target } from 'lucide-react';
import { StatusBadge } from '@/pages/DashboardPage';
import { useTaskDetailStore, type TaskFinding } from '@/stores/useTaskDetailStore';

type Tab = 'overview' | 'sessions' | 'findings';

// 任务详情:三 tab(概览/会话分段/发现)。
export default function TaskDetailPage() {
  const { id = '' } = useParams();
  const { overview, sessions, currentSession, findings, loading, error, open, control } = useTaskDetailStore();
  const [tab, setTab] = useState<Tab>('overview');

  useEffect(() => {
    if (id) void open(id);
    return () => useTaskDetailStore.getState().close();
  }, [id]);

  if (loading && !overview) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-500">加载中…</div>;
  }
  if (error && !overview) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-red-500">{error}</p>
        <Link to="/tasks" className="text-sm text-emerald-600 hover:underline">
          返回任务列表
        </Link>
      </div>
    );
  }
  if (!overview) return null;

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'overview', label: '概览' },
    { key: 'sessions', label: '会话分段', count: sessions.length },
    { key: 'findings', label: '发现', count: findings.length },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* 头部:名称/状态/控制 */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-3">
          <Link to="/tasks" className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-base font-semibold">{overview.name}</h1>
              <StatusBadge status={overview.status} />
            </div>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {overview.goal || overview.description || '—'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            to={`/chat?task=${overview.id}`}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Bot className="h-4 w-4" />
            对话
          </Link>
          {overview.status === 'running' ? (
            <button
              type="button"
              onClick={() => void control('pause')}
              className="flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-sm text-white hover:bg-amber-500"
            >
              <Pause className="h-4 w-4" />
              暂停
            </button>
          ) : overview.status === 'paused' ? (
            <button
              type="button"
              onClick={() => void control('resume')}
              className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              <Play className="h-4 w-4" />
              恢复
            </button>
          ) : null}
        </div>
      </div>

      {/* tab 条 */}
      <div className="flex shrink-0 gap-1 border-b border-slate-200 bg-white px-6 dark:border-slate-800 dark:bg-slate-900">
        {tabs.map(({ key, label, count }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              tab === key
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {label}
            {count != null && <span className="ml-1 text-xs opacity-60">{count}</span>}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-6">
        {tab === 'overview' && <OverviewTab />}
        {tab === 'sessions' && <SessionsTab />}
        {tab === 'findings' && <FindingsTab findings={findings} currentSession={currentSession} />}
      </div>
    </div>
  );
}

function OverviewTab() {
  const overview = useTaskDetailStore((s) => s.overview);
  if (!overview) return null;
  const f = overview.findings;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Card icon={Target} label="目标达成" value={`${overview.goalsMet}/${overview.goalsTotal}`} />
        <Card icon={Bug} label="漏洞总数" value={overview.findingsTotal} />
        <Card icon={ListTree} label="运行中 Worker" value={overview.inFlight} />
        <Card
          icon={ListTree}
          label="Token 用量"
          value={`${overview.tokens.input + overview.tokens.output}`}
        />
      </div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <SeverityCard label="严重" n={f.critical} cls="text-red-500" />
        <SeverityCard label="高危" n={f.high} cls="text-orange-500" />
        <SeverityCard label="中危" n={f.medium} cls="text-amber-500" />
        <SeverityCard label="低危" n={f.low} cls="text-sky-500" />
      </div>
      <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
        <div>
          <span className="text-slate-500 dark:text-slate-400">任务目标:</span>
          {overview.goal || '—'}
        </div>
        <div>
          <span className="text-slate-500 dark:text-slate-400">描述:</span>
          <span className="whitespace-pre-wrap">{overview.description || '—'}</span>
        </div>
        {overview.remark && (
          <div>
            <span className="text-slate-500 dark:text-slate-400">备注:</span>
            <span className="whitespace-pre-wrap">{overview.remark}</span>
          </div>
        )}
        <div>
          <span className="text-slate-500 dark:text-slate-400">创建时间:</span>
          {overview.createdAt ? overview.createdAt.replace('T', ' ').slice(0, 19) : '—'}
        </div>
      </div>
    </div>
  );
}

function Card({ icon: Icon, label, value }: { icon: typeof Target; label: string; value: number | string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="rounded-lg bg-emerald-500/10 p-2 text-emerald-600 dark:text-emerald-400">
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
        <p className="truncate text-xl font-semibold">{value}</p>
      </div>
    </div>
  );
}

function SeverityCard({ label, n, cls }: { label: string; n: number; cls: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {label}漏洞
      </p>
      <p className={`text-xl font-semibold ${n > 0 ? cls : 'text-slate-400'}`}>{n}</p>
    </div>
  );
}

function SessionsTab() {
  const { sessions, currentSession } = useTaskDetailStore();
  if (sessions.length === 0) {
    return <div className="py-16 text-center text-sm text-slate-500">还没有会话分段,发起对话后自动创建。</div>;
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {sessions.map((s) => (
        <li key={s.seq} className="flex items-center justify-between px-4 py-3 text-sm">
          <span className="flex items-center gap-2">
            <ListTree className="h-4 w-4 text-slate-400" />
            分段 #{s.seq}
            {s.seq === currentSession && (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                当前
              </span>
            )}
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {s.createdAt ? s.createdAt.replace('T', ' ').slice(0, 19) : '—'}
          </span>
        </li>
      ))}
    </ul>
  );
}

function FindingsTab({ findings, currentSession }: { findings: TaskFinding[]; currentSession: number }) {
  if (findings.length === 0) {
    return <div className="py-16 text-center text-sm text-slate-500">还没有漏洞发现。任务推进后,Worker 确认的漏洞会出现在这里。</div>;
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {findings.map((f) => (
        <li key={f.id} className="px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-sm font-medium">{f.name}</span>
            <SeverityBadge severity={f.severity} />
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">{f.summary}</p>
          <p className="mt-1 text-xs text-slate-400">
            {f.vulnclass} · {f.status}
            {currentSession > 0 && ` · 分段 #${currentSession}`}
          </p>
        </li>
      ))}
    </ul>
  );
}

function SeverityBadge({ severity }: { severity: string }) {
  const map: Record<string, string> = {
    critical: 'bg-red-500/10 text-red-500',
    high: 'bg-orange-500/10 text-orange-500',
    medium: 'bg-amber-500/10 text-amber-600',
    low: 'bg-sky-500/10 text-sky-600',
  };
  const zh: Record<string, string> = { critical: '严重', high: '高危', medium: '中危', low: '低危' };
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${map[severity] ?? map.low}`}>
      {zh[severity] ?? severity}
    </span>
  );
}
