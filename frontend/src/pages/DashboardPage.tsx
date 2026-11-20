import { useEffect } from 'react';
import { Activity, Database, ListChecks, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDashboardStore } from '@/stores/useDashboardStore';

// 仪表盘:统计卡片 + 最近任务列表(Phase 1;Phase 2 扩展图表与进行中任务面板)。
export default function DashboardPage() {
  const { stats, tasks, loading, error, load } = useDashboardStore();

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !stats) {
    return <div className="flex h-full items-center justify-center text-slate-500">加载中…</div>;
  }
  if (error && !stats) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-red-500">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
        >
          重试
        </button>
      </div>
    );
  }

  const taskCount = tasks.length;

  return (
    <div className="space-y-6 p-6">
      {/* 统计卡片 */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard icon={ListChecks} label="任务总数" value={taskCount} />
        <StatCard icon={Database} label="资产数" value={stats?.assets ?? 0} />
        <StatCard icon={Activity} label="流量条数" value={stats?.traffic ?? 0} />
        <StatCard
          icon={stats?.llmConfigured ? ShieldCheck : ShieldAlert}
          label="LLM"
          value={stats?.llmConfigured ? '已配置' : '未配置'}
        />
      </div>

      {/* 最近任务 */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">最近任务</h2>
          <Link to="/tasks" className="text-sm text-emerald-600 hover:underline dark:text-emerald-400">
            查看全部 →
          </Link>
        </div>
        {taskCount === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            还没有任务。前往「任务」页创建第一个渗透测试任务。
          </div>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {tasks.slice(0, 5).map((t) => (
              <li key={t.id} className="flex items-center justify-between px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.createdAt ? t.createdAt.slice(0, 16).replace('T', ' ') : '—'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs">
                  <StatusBadge status={t.status} />
                  <span className="text-slate-500 dark:text-slate-400">漏洞 {t.findingsTotal}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function StatCard({ icon: Icon, label, value }: { icon: typeof ListChecks; label: string; value: number | string }) {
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

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    created: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    running: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    paused: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
    done: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    failed: 'bg-red-500/10 text-red-600 dark:text-red-400',
  };
  return <span className={`rounded-full px-2 py-0.5 ${map[status] ?? map.created}`}>{status}</span>;
}
