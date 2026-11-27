import { useEffect } from 'react';
import { Activity, Database, ListChecks, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import StatusBadge from '@/components/common/StatusBadge';
import ActivityFeedCard from '@/components/dashboard/ActivityFeedCard';
import AssetCountsCard from '@/components/dashboard/AssetCountsCard';
import FindingOverviewCard from '@/components/dashboard/FindingOverviewCard';
import PendingApprovalsCard from '@/components/dashboard/PendingApprovalsCard';
import SystemHealthCard from '@/components/dashboard/SystemHealthCard';
import TokenUsageCard from '@/components/dashboard/TokenUsageCard';
import TrafficRecentCard from '@/components/dashboard/TrafficRecentCard';
import { useApprovalsStore } from '@/stores/useApprovalsStore';
import { useDashboardStore } from '@/stores/useDashboardStore';

// 仪表盘:Phase 1 统计卡 + 最近任务为基座,Task 24 吸收上游 dashboard 增量
// (系统健康/待审批/ token 图/资产分布/发现概览/流量近况/活动流),不推翻基座。
// 轮询分组沿用上游(6997a46 dashboard/page.tsx):
// - 5s:stats/tasks/metrics/活动流(loadFast)+ 待审批(approvals.loadPending)
// - 15s:资产计数/usage/发现统计/流量近况(loadSlow)
const FAST_MS = 5000;
const SLOW_MS = 15000;

export default function DashboardPage() {
  const { stats, tasks, loading, error, metrics, load, loadFast, loadSlow } = useDashboardStore();
  const loadPending = useApprovalsStore((s) => s.loadPending);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadFast();
    void loadPending();
    void loadSlow();
    const fast = setInterval(() => {
      void loadFast();
      void loadPending();
    }, FAST_MS);
    const slow = setInterval(() => void loadSlow(), SLOW_MS);
    return () => {
      clearInterval(fast);
      clearInterval(slow);
    };
  }, [loadFast, loadSlow, loadPending]);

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
    <div className="flex h-full min-h-0 w-full flex-col gap-3 p-2">
      {/* 统计卡片(Phase 1 基座) */}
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

      {/* 增量:系统健康 + 待审批提醒 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SystemHealthCard metrics={metrics} />
        <PendingApprovalsCard />
      </div>

      {/* 增量:token 消耗图 */}
      <TokenUsageCard />

      {/* 增量:资产分布 / 发现概览 / 流量近况 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <AssetCountsCard />
        <FindingOverviewCard />
        <TrafficRecentCard />
      </div>

      {/* 增量:活动流 */}
      <ActivityFeedCard />

      {/* 最近任务(Phase 1 基座) */}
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
