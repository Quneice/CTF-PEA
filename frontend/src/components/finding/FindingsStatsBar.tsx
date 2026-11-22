import { Bug, Clock, Info, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { FindingStatsData } from '@/stores/useFindingsStore';

interface StatCard {
  label: string;
  value: number;
  icon: typeof Bug;
  tone: string;
}

/** 统计条:总数(distinct)/待处理/严重/高危/中危/低危,随当前筛选联动(upstream statCards 语义)。 */
export default function FindingsStatsBar({ stats }: { stats: FindingStatsData | null }) {
  const total = stats?.distinctTotal ?? stats?.total ?? 0;
  const cards: StatCard[] = [
    { label: '漏洞总数', value: total, icon: Bug, tone: 'text-slate-700 dark:text-slate-200' },
    { label: '待处理', value: stats?.pending ?? 0, icon: Clock, tone: 'text-amber-500' },
    { label: '严重', value: stats?.critical ?? 0, icon: ShieldAlert, tone: 'text-red-600 dark:text-red-400' },
    { label: '高危', value: stats?.high ?? 0, icon: TriangleAlert, tone: 'text-orange-500' },
    { label: '中危', value: stats?.medium ?? 0, icon: TriangleAlert, tone: 'text-amber-500' },
    { label: '低危', value: stats?.low ?? 0, icon: Info, tone: 'text-slate-500 dark:text-slate-400' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {cards.map((c) => {
        const Icon = c.icon;
        return (
          <div
            key={c.label}
            className="rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{c.label}</p>
            <p className={`mt-1 flex items-center gap-2 text-xl font-semibold tabular-nums ${c.tone}`}>
              <Icon className="h-4 w-4" aria-hidden="true" />
              {c.value}
            </p>
          </div>
        );
      })}
    </div>
  );
}
