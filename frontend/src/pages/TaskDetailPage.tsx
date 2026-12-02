import { Suspense, useEffect } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Bot, Pause, Play } from 'lucide-react';
import StatusBadge from '@/components/common/StatusBadge';
import Tabs from '@/components/common/Tabs';
import { TASK_TABS, resolveTaskTab } from '@/components/task/tabRegistry';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';

// 任务详情外壳(Phase 2 Task4 重构):头部摘要 + 13 tab 条 + 懒挂载的 tab 面板。
// tab 顺序与 ?tab= 同步约定对齐上游(up:detail/page.tsx);面板内容全部由
// components/task/tabRegistry.tsx 注册(全计划唯一的 tab 接线点)。
// 头部控制按钮 = server 路由 ∩ 上游调用 的交集:仅 pause|resume
// (server 无任务级停止端点,台账 Ruling-6;归档/LLM 链入口归后续任务)。

const TERMINAL_STATUSES = new Set(['done', 'failed', 'timeout']);

export default function TaskDetailPage() {
  const { id = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { overview, loading, error, open, control } = useTaskDetailStore();

  const tab = resolveTaskTab(searchParams.get('tab'));
  const activeEntry = TASK_TABS.find((t) => t.key === tab) ?? TASK_TABS[0];

  useEffect(() => {
    if (id) void open(id);
    return () => useTaskDetailStore.getState().close();
  }, [id, open]);

  const setTab = (key: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', key);
    setSearchParams(params, { replace: true });
  };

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

  const terminal = TERMINAL_STATUSES.has(overview.status);

  return (
    <div className="flex h-full flex-col">
      {/* 头部:返回/名称/状态/控制(对照上游 detail/page.tsx 头部摘要行) */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/tasks"
            aria-label="返回任务列表"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-base font-semibold" title={overview.name}>
                {overview.name}
              </h1>
              <code className="hidden rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500 sm:inline dark:bg-slate-800 dark:text-slate-400">
                {overview.id}
              </code>
              <StatusBadge status={overview.status} />
            </div>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {overview.goal || overview.description || '—'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            to={`/tasks/${overview.id}?tab=sessions`}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Bot className="h-4 w-4" />
            对话
          </Link>
          {/* 控制:server POST /api/tasks/{id}/control 仅 pause|resume;终态无动作 */}
          {!terminal && (overview.status === 'paused' ? (
            <button
              type="button"
              onClick={() => void control('resume')}
              className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              <Play className="h-4 w-4" />
              恢复
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void control('pause')}
              className="flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-sm text-white hover:bg-amber-500"
            >
              <Pause className="h-4 w-4" />
              暂停
            </button>
          ))}
        </div>
      </div>

      {/* tab 条(13 tab,顺序=注册表) */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-6 pt-1 dark:border-slate-800 dark:bg-slate-900">
        <Tabs tabs={TASK_TABS.map(({ key, label }) => ({ key, label }))} active={tab} onChange={setTab} />
      </div>

      {/* 激活面板(lazy 注册,统一 taskId 入参) */}
      <div className="min-h-0 flex-1 overflow-auto p-2">
        <Suspense fallback={<div className="py-16 text-center text-sm text-slate-500">加载中…</div>}>
          <activeEntry.component taskId={id} terminal={terminal} />
        </Suspense>
      </div>
    </div>
  );
}
