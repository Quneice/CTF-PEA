import SeverityBadge from './SeverityBadge';
import type { FindingRow } from '@/stores/useFindingsStore';

// 发现表格:严重度/名称/类型/状态/任务/时间。
export default function FindingsTable({ items }: { items: FindingRow[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <th className="px-4 py-2.5 font-medium">严重度</th>
            <th className="px-4 py-2.5 font-medium">名称</th>
            <th className="px-4 py-2.5 font-medium">类型</th>
            <th className="px-4 py-2.5 font-medium">状态</th>
            <th className="px-4 py-2.5 font-medium">任务</th>
            <th className="px-4 py-2.5 font-medium">时间</th>
          </tr>
        </thead>
        <tbody>
          {items.map((f) => (
            <tr key={f.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
              <td className="px-4 py-2.5">
                <SeverityBadge severity={f.severity} />
              </td>
              <td className="max-w-64 px-4 py-2.5">
                <p className="truncate font-medium">{f.name}</p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">{f.summary}</p>
              </td>
              <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">{f.vulnclass}</td>
              <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">{f.status}</td>
              <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                {f.taskId ? `#${f.taskId}` : '—'}
              </td>
              <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                {f.ts ? f.ts.replace('T', ' ').slice(0, 19) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
