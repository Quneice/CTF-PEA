import { Bug, ListTree, Target } from 'lucide-react';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';

// 总览 tab:自 Phase 1 TaskDetailPage 内联组件原样迁入(2026-11 Phase2 Task4 挂到 tabRegistry)。
// 行为不变:同一 store 字段、同一卡片布局与文案。
export default function OverviewTab() {
  const overview = useTaskDetailStore((s) => s.overview);
  if (!overview) return null;
  const f = overview.findings;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Card icon={Target} label="目标达成" value={`${overview.goalsMet}/${overview.goalsTotal}`} />
        <Card icon={Bug} label="漏洞总数" value={overview.findingsTotal} />
        <Card icon={ListTree} label="运行中 Worker" value={overview.inFlight} />
        <Card icon={ListTree} label="Token 用量" value={`${overview.tokens.input + overview.tokens.output}`} />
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
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}漏洞</p>
      <p className={`text-xl font-semibold ${n > 0 ? cls : 'text-slate-400'}`}>{n}</p>
    </div>
  );
}
