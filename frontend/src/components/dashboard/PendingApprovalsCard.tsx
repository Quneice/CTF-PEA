import { Link } from 'react-router-dom';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useApprovalsStore } from '@/stores/useApprovalsStore';
import GradientEdge from './GradientEdge';

// 待审批提醒卡(Task 24 吸收上游 dashboard pending 区):
// 数据复用 useApprovalsStore(Phase 2 已交付 GET /api/intercept/pending 映射),
// 仪表盘只做计数提醒 + 前 3 条概览,决策仍回审批页完成。
export default function PendingApprovalsCard({ limit = 3 }: { limit?: number }) {
  const pending = useApprovalsStore((s) => s.pending);
  const count = pending.length;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-orange-500 to-amber-600" />
      <div className="mb-3 flex items-center gap-1.5">
        {count > 0 ? (
          <ShieldAlert className="size-3.5 text-amber-500" />
        ) : (
          <ShieldCheck className="size-3.5 text-emerald-500" />
        )}
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">待审批</h2>
        <Link
          to="/intercept/approvals"
          className="ml-auto text-xs text-emerald-600 hover:underline dark:text-emerald-400"
        >
          前往审批 →
        </Link>
      </div>
      {count === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">没有待审批操作</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium text-amber-600 dark:text-amber-400">{count} 条待审批操作需要确认</p>
          <ul className="space-y-1">
            {pending.slice(0, limit).map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-xs">
                <span className="shrink-0 rounded border border-slate-300 bg-slate-50 px-1 py-0 font-mono text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {p.toolName || 'tool'}
                </span>
                <span className="truncate text-slate-500 dark:text-slate-400">
                  {p.agentName}
                  {p.reason ? ` · ${p.reason}` : ''}
                </span>
              </li>
            ))}
          </ul>
          {count > limit && (
            <p className="text-xs text-slate-400 dark:text-slate-500">还有 {count - limit} 条…</p>
          )}
        </div>
      )}
    </section>
  );
}
