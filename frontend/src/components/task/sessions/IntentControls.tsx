import { useState } from 'react';
import { Loader2, Pause, Play, Trash2 } from 'lucide-react';
import Modal from '@/components/common/Modal';
import Switch from '@/components/common/Switch';
import { useSessionsStore } from '@/stores/useSessionsStore';
import type { IntentNode } from '@/stores/useSessionsStore';

// 意图级控制(server POST /api/tasks/{id}/intents/{iid}/control):
// running → 暂停;paused → 恢复;running/paused/open → 删除。
// 删除双模式(对照上游 AlertDialog):soft=假删除(置 deleted + 记原因,保留产出)
// / hard=真删除(级联移除独占子孙);cancel 必填原因(server 校验)。

function canDelete(state: string): boolean {
  return state === 'running' || state === 'paused' || state === 'open';
}

interface IntentControlsProps {
  intent: IntentNode;
  /** compact=树行小按钮;默认=流头部带文字 */
  compact?: boolean;
}

export default function IntentControls({ intent, compact = false }: IntentControlsProps) {
  const controllingId = useSessionsStore((s) => s.controllingId);
  const controlIntent = useSessionsStore((s) => s.controlIntent);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [hard, setHard] = useState(false);

  const busy = controllingId === intent.id;
  if (intent.inherited) return null; // 继承意图只读(server 拒绝控制)

  const run = (action: 'pause' | 'resume' | 'cancel') => {
    void controlIntent(intent.id, action, action === 'cancel' ? { reason, hard } : undefined).then((ok) => {
      if (ok) {
        setConfirmOpen(false);
        setReason('');
        setHard(false);
      }
    });
  };

  const iconBtn = (child: React.ReactNode, label: string, onClick: () => void, cls = '') => (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      title={label}
      aria-label={label}
      className={`flex items-center justify-center rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 ${cls}`}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : child}
    </button>
  );

  return (
    <span className="inline-flex items-center gap-0.5">
      {intent.state === 'running' && iconBtn(<Pause className="h-3.5 w-3.5" />, '暂停此意图', () => void run('pause'), compact ? 'hover:text-amber-600' : '')}
      {intent.state === 'paused' && iconBtn(<Play className="h-3.5 w-3.5" />, '恢复此意图', () => void run('resume'), compact ? 'hover:text-emerald-600' : '')}
      {canDelete(intent.state) &&
        (compact ? (
          iconBtn(<Trash2 className="h-3.5 w-3.5" />, '删除此意图', () => setConfirmOpen(true), 'hover:text-red-500')
        ) : (
          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={busy}
            className="ml-1 flex items-center gap-1 rounded-md border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-500/40 dark:text-red-400 dark:hover:bg-red-500/10"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            删除
          </button>
        ))}

      <Modal open={confirmOpen} onClose={() => setConfirmOpen(false)} title={`删除意图 #${intent.id}`} width="30rem">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {hard ? (
            <>
              <strong className="text-red-600 dark:text-red-400">真删除</strong>:物理删除该意图及其独占下游(级联到叶子),
              共享节点与任务根事实保留,操作不可撤销。
            </>
          ) : (
            <>
              <strong>假删除</strong>(默认):意图停到 deleted 并记录删除原因,保留节点与全部产出/血缘,可追溯。
            </>
          )}
        </p>
        <div className="mt-3 flex items-center gap-2 text-sm">
          <Switch checked={hard} onChange={setHard} disabled={busy} />
          <span className="text-slate-600 dark:text-slate-300">真删除(级联移除独占子孙)</span>
        </div>
        <label className="mt-3 block text-sm font-medium" htmlFor={`cancel-reason-${intent.id}`}>
          删除原因(必填,告知 planner 重新规划)
        </label>
        <textarea
          id={`cancel-reason-${intent.id}`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          autoFocus
          placeholder="例如:超出授权范围 / 目标已由其他意图覆盖"
          className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm focus:border-emerald-500 focus:outline-none dark:border-slate-600 dark:bg-slate-800"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmOpen(false)}
            disabled={busy}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => run('cancel')}
            disabled={busy || !reason.trim()}
            className="flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {hard ? '确认真删除' : '确认假删除'}
          </button>
        </div>
      </Modal>
    </span>
  );
}
