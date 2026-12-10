import { Cpu, HardDrive, MemoryStick } from 'lucide-react';
import type { SystemMetricsView } from '@/stores/useDashboardStore';
import GradientEdge from './GradientEdge';

function barColor(percent: number): string {
  if (percent >= 90) return 'bg-red-500';
  if (percent >= 70) return 'bg-amber-500';
  return 'bg-emerald-500';
}

// 系统健康卡(Task 24 吸收上游 SystemResourceStatus):
// GET /api/system/metrics 的 CPU/内存/数据磁盘占用条;不支持的环境显示说明文案。
export default function SystemHealthCard({ metrics }: { metrics: SystemMetricsView | null }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-emerald-500 to-teal-600" />
      <div className="mb-3 flex items-center gap-1.5">
        <Cpu className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">系统健康</h2>
        <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">5s 刷新</span>
      </div>
      {!metrics || !metrics.supported ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          当前环境不提供资源指标
        </p>
      ) : (
        <div className="space-y-2.5">
          {(
            [
              { Icon: Cpu, label: 'CPU', m: metrics.cpu },
              { Icon: MemoryStick, label: '内存', m: metrics.memory },
              { Icon: HardDrive, label: '数据盘', m: metrics.dataDisk },
            ] as const
          ).map(({ Icon, label, m }) => (
            <div key={label}>
              <div className="mb-1 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1">
                  <Icon className="size-3" />
                  {label}
                </span>
                <span className="tabular-nums">{m.percent.toFixed(1)}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div className={`h-full rounded-full ${barColor(m.percent)}`} style={{ width: `${Math.min(100, m.percent)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
