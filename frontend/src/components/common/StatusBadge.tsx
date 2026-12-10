// 任务状态徽章(slate 灰阶 + 语义色;dark: 双写)。
// 自 Phase 1 的 pages/DashboardPage.tsx 上移到通用组件集,任务列表/详情/仪表盘共用。
const STATUS_CLASS: Record<string, string> = {
  created: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  running: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  paused: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  done: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  failed: 'bg-red-500/10 text-red-600 dark:text-red-400',
};

export default function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`rounded-full px-2 py-0.5 ${STATUS_CLASS[status] ?? STATUS_CLASS.created}`}>{status}</span>
  );
}
