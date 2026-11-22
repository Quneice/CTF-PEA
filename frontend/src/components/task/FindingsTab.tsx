import SeverityBadge from '@/components/finding/SeverityBadge';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';

// 发现 tab:自 Phase 1 TaskDetailPage 内联组件原样迁入(2026-11 Phase2 Task4 挂到 tabRegistry)。
// 行为不变:同一 store 字段(findings + currentSession)、同一空态与行内文案。
// 上游发现 tab 的表格/详情联动由后续任务替换注册行,这里保持 Phase 1 只读列表。
export default function FindingsTab() {
  const { findings, currentSession } = useTaskDetailStore();
  if (findings.length === 0) {
    return (
      <div className="py-16 text-center text-sm text-slate-500">
        还没有漏洞发现。任务推进后,Worker 确认的漏洞会出现在这里。
      </div>
    );
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {findings.map((f) => (
        <li key={f.id} className="px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-sm font-medium">{f.name}</span>
            <SeverityBadge severity={f.severity} />
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">{f.summary}</p>
          <p className="mt-1 text-xs text-slate-400">
            {f.vulnclass} · {f.status}
            {currentSession > 0 && ` · 分段 #${currentSession}`}
          </p>
        </li>
      ))}
    </ul>
  );
}
