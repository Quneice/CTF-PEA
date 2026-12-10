import { Link } from 'react-router-dom';
import { Bug } from 'lucide-react';
import { useDashboardStore } from '@/stores/useDashboardStore';
import GradientEdge from './GradientEdge';

const SEVERITY_META = [
  { key: 'critical', label: '严重', cls: 'bg-red-500' },
  { key: 'high', label: '高危', cls: 'bg-orange-500' },
  { key: 'medium', label: '中危', cls: 'bg-amber-500' },
  { key: 'low', label: '低危', cls: 'bg-slate-400' },
] as const;

// 发现概览卡(Task 24 吸收上游 dashboard 发现区,聚合视角):
// GET /api/exploration/findings/stats 的严重度分布 + 待确认计数;列表仍归发现页。
export default function FindingOverviewCard() {
  const stats = useDashboardStore((s) => s.findingStats);
  const total = stats?.total ?? 0;
  const max = Math.max(1, ...(SEVERITY_META.map((s) => stats?.[s.key] ?? 0)));

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-red-500 to-rose-600" />
      <div className="mb-3 flex items-center gap-1.5">
        <Bug className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">发现概览</h2>
        <Link to="/findings" className="ml-auto text-xs text-emerald-600 hover:underline dark:text-emerald-400">
          查看全部 →
        </Link>
      </div>
      {total === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">还没有发现记录</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-slate-700 dark:text-slate-200">
            共 {total} 条
            {(stats?.pending ?? 0) > 0 && (
              <span className="ml-1 text-amber-600 dark:text-amber-400">· 待确认 {stats?.pending}</span>
            )}
          </p>
          {SEVERITY_META.map((s) => {
            const n = stats?.[s.key] ?? 0;
            if (n === 0) return null;
            return (
              <div key={s.key} className="flex items-center gap-2 text-xs">
                <span className="w-10 shrink-0 text-slate-500 dark:text-slate-400">{s.label}</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div className={`h-full rounded-full ${s.cls}`} style={{ width: `${(n / max) * 100}%` }} />
                </div>
                <span className="w-8 shrink-0 text-right tabular-nums text-slate-500 dark:text-slate-400">{n}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
