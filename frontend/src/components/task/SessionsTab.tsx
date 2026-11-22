import { ListTree } from 'lucide-react';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';

// 会话 tab:自 Phase 1 TaskDetailPage 内联组件原样迁入(2026-11 Phase2 Task4 挂到 tabRegistry)。
// 行为不变:同一 store 字段、同一空态与列表文案。
// 注:任务域对话仍在 ChatPage(Phase 1 布局),上游的 sessions tab 会话视图由后续任务接管。
export default function SessionsTab() {
  const { sessions, currentSession } = useTaskDetailStore();
  if (sessions.length === 0) {
    return <div className="py-16 text-center text-sm text-slate-500">还没有会话分段,发起对话后自动创建。</div>;
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {sessions.map((s) => (
        <li key={s.seq} className="flex items-center justify-between px-4 py-3 text-sm">
          <span className="flex items-center gap-2">
            <ListTree className="h-4 w-4 text-slate-400" />
            分段 #{s.seq}
            {s.seq === currentSession && (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                当前
              </span>
            )}
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {s.createdAt ? s.createdAt.replace('T', ' ').slice(0, 19) : '—'}
          </span>
        </li>
      ))}
    </ul>
  );
}
