import { useState } from 'react';
import { Check, ListChecks, Pencil, Plus, Trash2, X } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import { useTaskOverviewStore, type OverviewGoal } from '@/stores/useTaskOverviewStore';

// 目标管理卡(语义对照 up:overview-tab 目标管理卡):查看/新增/行内编辑/删除本任务的探索目标。
// server 语义:新增/修改会记触发唤醒 planner 并复活任务(终态→running),删除仅通知 planner 不复活。
// 目标 = 最终可交付/可核验的结果,不是攻击步骤或侦察动作。

const GOAL_STATE_META: Record<string, { label: string; cls: string }> = {
  open: { label: '进行中', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  met: { label: '已达成', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
};

function GoalStateChip({ state }: { state: string }) {
  const meta = GOAL_STATE_META[state] ?? { label: state || '未知', cls: GOAL_STATE_META.open.cls };
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${meta.cls}`}>{meta.label}</span>;
}

interface GoalsCardProps {
  taskId: string;
}

export default function GoalsCard({ taskId }: GoalsCardProps) {
  const goals = useTaskOverviewStore((s) => s.goals);
  const busy = useTaskOverviewStore((s) => s.goalsBusy);
  const error = useTaskOverviewStore((s) => s.goalsError);
  const addGoal = useTaskOverviewStore((s) => s.addGoal);
  const updateGoal = useTaskOverviewStore((s) => s.updateGoal);
  const deleteGoal = useTaskOverviewStore((s) => s.deleteGoal);

  const [text, setText] = useState('');
  const [vuln, setVuln] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editVuln, setEditVuln] = useState('');
  const [deleting, setDeleting] = useState<OverviewGoal | null>(null);

  const submitAdd = () => {
    if (!text.trim() || busy) return;
    void addGoal(taskId, text, vuln).then((ok) => {
      if (ok) {
        setText('');
        setVuln('');
      }
    });
  };

  const startEdit = (g: OverviewGoal) => {
    setEditingId(g.id);
    setEditText(g.text);
    setEditVuln(g.vulnclass);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
    setEditVuln('');
  };

  const saveEdit = (g: OverviewGoal) => {
    if (!editText.trim() || busy) return;
    void updateGoal(taskId, g.id, editText, editVuln).then((ok) => {
      if (ok) cancelEdit();
    });
  };

  const remove = (g: OverviewGoal) => {
    setDeleting(null);
    void deleteGoal(taskId, g.id);
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <ListChecks className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
        目标管理
        <span className="text-xs font-normal text-slate-400 dark:text-slate-500">
          共 {goals.length} 条 · 新增/修改会通知规划者并复活任务,删除仅通知不复活
        </span>
      </div>

      {/* 新增表单 */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input min-w-56 flex-1"
          placeholder="新增目标:最终要拿到的可核验结果"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitAdd();
          }}
          disabled={busy}
        />
        <input
          className="input w-36"
          placeholder="漏洞类别(可选)"
          value={vuln}
          onChange={(e) => setVuln(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitAdd();
          }}
          disabled={busy}
        />
        <button
          type="button"
          onClick={submitAdd}
          disabled={busy || !text.trim()}
          aria-label="新增目标"
          className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Plus className="h-3.5 w-3.5" />
          新增
        </button>
        {error && <span className="text-xs text-red-500">{error}</span>}
      </div>

      {/* 目标列表 */}
      {goals.length > 0 ? (
        <div className="space-y-1.5">
          {goals.map((g) =>
            editingId === g.id ? (
              <div key={g.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-700">
                <input
                  className="input min-w-56 flex-1"
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveEdit(g);
                    if (e.key === 'Escape') cancelEdit();
                  }}
                  disabled={busy}
                  autoFocus
                />
                <input
                  className="input w-36"
                  placeholder="漏洞类别(可选)"
                  value={editVuln}
                  onChange={(e) => setEditVuln(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveEdit(g);
                    if (e.key === 'Escape') cancelEdit();
                  }}
                  disabled={busy}
                />
                <button
                  type="button"
                  onClick={() => saveEdit(g)}
                  disabled={busy || !editText.trim()}
                  title="保存"
                  aria-label="保存目标"
                  className="rounded p-1 text-emerald-600 hover:bg-slate-100 disabled:opacity-50 dark:text-emerald-400 dark:hover:bg-slate-800"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={busy}
                  title="取消"
                  aria-label="取消编辑"
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div
                key={g.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700"
              >
                <GoalStateChip state={g.state} />
                <span className="min-w-0 flex-1 break-words">{g.text}</span>
                {g.vulnclass && (
                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    {g.vulnclass}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => startEdit(g)}
                  disabled={busy}
                  title="编辑"
                  aria-label={`编辑目标 ${g.text}`}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(g)}
                  disabled={busy}
                  title="删除"
                  aria-label={`删除目标 ${g.text}`}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-500 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ),
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400 dark:text-slate-500">暂无目标,任务目标会由规划者拆解,也可在此手动添加。</p>
      )}

      <ConfirmDialog
        open={deleting != null}
        title="删除目标"
        message={`确定删除目标「${deleting?.text ?? ''}」?删除仅通知规划者重新规划,不会复活已完成的任务。`}
        danger
        onConfirm={() => deleting && remove(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
