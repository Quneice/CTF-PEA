import { Link } from 'react-router-dom';
import { ScrollText } from 'lucide-react';
import { timeAgo } from '@/lib/formatters';
import { useDashboardStore } from '@/stores/useDashboardStore';
import GradientEdge from './GradientEdge';

const KIND_LABEL: Record<string, string> = {
  text: '输出',
  tool_use: '工具',
  tool_result: '结果',
  intent: '意图',
  llm_switch: '模型切换',
  llm_failover: '链路切换',
  usage: '用量',
};

function workerLabel(worker: string): string {
  if (worker === 'planner') return '规划';
  if (worker === 'mainagent') return '主控';
  if (worker === 'system') return '系统';
  return worker || '—';
}

// 活动流卡(Task 24 吸收上游 dashboard 活动流区):
// 最新任务的活动增量(since=游标续拉,seq 去重合并),展示最近 12 条;完整流在任务详情。
export default function ActivityFeedCard() {
  const activity = useDashboardStore((s) => s.activity);
  const rows = activity.slice(-12).reverse(); // 最新在前
  const latestTaskId = useDashboardStore((s) => s.activityTaskId);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-violet-500 to-purple-600" />
      <div className="mb-3 flex items-center gap-1.5">
        <ScrollText className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">活动流</h2>
        <span className="text-xs text-slate-400 dark:text-slate-500">最新任务实时动态</span>
        {latestTaskId && (
          <Link
            to={`/tasks/${latestTaskId}`}
            className="ml-auto text-xs text-emerald-600 hover:underline dark:text-emerald-400"
          >
            打开任务 →
          </Link>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          暂无活动。运行任务后,这里会滚动展示执行动态。
        </p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((a) => (
            <li key={a.seq} className="flex items-center gap-2 text-xs">
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {workerLabel(a.worker)}
              </span>
              <span className="shrink-0 text-slate-400 dark:text-slate-500">
                {KIND_LABEL[a.kind] ?? a.kind}
                {a.tool ? `:${a.tool}` : ''}
              </span>
              <span className={`min-w-0 flex-1 truncate ${a.isError ? 'text-red-500' : 'text-slate-600 dark:text-slate-300'}`}>
                {a.summary || '—'}
              </span>
              <span className="shrink-0 text-slate-400 dark:text-slate-500">{timeAgo(a.ts)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
