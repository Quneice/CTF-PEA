import { useState } from 'react';
import { Check, Pencil, Plus, ShieldAlert, Trash2, X } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Select from '@/components/common/Select';
import { useTaskOverviewStore, type OverviewConstraint } from '@/stores/useTaskOverviewStore';

// 操作约束卡(语义对照 up:overview-tab 约束管理卡):allow=允许 / deny=禁止。
// 约束在下一轮规划时注入 planner/worker 的系统提示以框定探索边界(注入范围可在系统设置里
// 按 planner/worker 开关);增删改【不】即时通知 planner,下一轮规划自然读到(server 语义)。

const KIND_OPTIONS = [
  { value: 'deny', label: '禁止' },
  { value: 'allow', label: '允许' },
];

function KindChip({ kind }: { kind: string }) {
  const allow = kind === 'allow';
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
        allow
          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
          : 'bg-red-500/15 text-red-600 dark:text-red-400'
      }`}
    >
      {allow ? '允许' : '禁止'}
    </span>
  );
}

interface ConstraintsCardProps {
  taskId: string;
}

export default function ConstraintsCard({ taskId }: ConstraintsCardProps) {
  const constraints = useTaskOverviewStore((s) => s.constraints);
  const busy = useTaskOverviewStore((s) => s.constraintsBusy);
  const error = useTaskOverviewStore((s) => s.constraintsError);
  const addConstraint = useTaskOverviewStore((s) => s.addConstraint);
  const updateConstraint = useTaskOverviewStore((s) => s.updateConstraint);
  const deleteConstraint = useTaskOverviewStore((s) => s.deleteConstraint);

  const [kind, setKind] = useState('deny');
  const [text, setText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editKind, setEditKind] = useState('deny');
  const [editText, setEditText] = useState('');
  const [deleting, setDeleting] = useState<OverviewConstraint | null>(null);

  const submitAdd = () => {
    if (!text.trim() || busy) return;
    void addConstraint(taskId, text, kind).then((ok) => {
      if (ok) setText('');
    });
  };

  const startEdit = (c: OverviewConstraint) => {
    setEditingId(c.id);
    setEditKind(c.kind);
    setEditText(c.text);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditKind('deny');
    setEditText('');
  };

  const saveEdit = (c: OverviewConstraint) => {
    if (!editText.trim() || busy) return;
    void updateConstraint(taskId, c.id, editText, editKind).then((ok) => {
      if (ok) cancelEdit();
    });
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <ShieldAlert className="h-4 w-4 text-amber-500" />
        操作约束
        <span className="text-xs font-normal text-slate-400 dark:text-slate-500">
          共 {constraints.length} 条 · 下一轮规划时注入 planner/worker,改动不打断当前执行
        </span>
      </div>

      {/* 新增表单 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-24">
          <Select value={kind} onChange={setKind} options={KIND_OPTIONS} />
        </div>
        <input
          className="input min-w-56 flex-1"
          placeholder="例如:不得攻击 192.168.0.0/16 / 允许对 *.example.com 做端口扫描"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitAdd();
          }}
          disabled={busy}
        />
        <button
          type="button"
          onClick={submitAdd}
          disabled={busy || !text.trim()}
          aria-label="新增约束"
          className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Plus className="h-3.5 w-3.5" />
          新增
        </button>
        {error && <span className="text-xs text-red-500">{error}</span>}
      </div>

      {/* 约束列表 */}
      {constraints.length > 0 ? (
        <div className="space-y-1.5">
          {constraints.map((c) =>
            editingId === c.id ? (
              <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 dark:border-slate-700">
                <div className="w-24">
                  <Select value={editKind} onChange={setEditKind} options={KIND_OPTIONS} />
                </div>
                <input
                  className="input min-w-56 flex-1"
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveEdit(c);
                    if (e.key === 'Escape') cancelEdit();
                  }}
                  disabled={busy}
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => saveEdit(c)}
                  disabled={busy || !editText.trim()}
                  title="保存"
                  aria-label="保存约束"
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
                key={c.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700"
              >
                <KindChip kind={c.kind} />
                <span className="min-w-0 flex-1 break-words">{c.text}</span>
                {c.origin === 'agent' && (
                  <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">Agent</span>
                )}
                <button
                  type="button"
                  onClick={() => startEdit(c)}
                  disabled={busy}
                  title="编辑"
                  aria-label={`编辑约束 ${c.text}`}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(c)}
                  disabled={busy}
                  title="删除"
                  aria-label={`删除约束 ${c.text}`}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-500 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ),
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400 dark:text-slate-500">暂无操作约束,可添加允许/禁止规则框定探索边界。</p>
      )}

      <ConfirmDialog
        open={deleting != null}
        title="删除约束"
        message={`确定删除约束「${deleting?.text ?? ''}」?下一轮规划生效。`}
        danger
        onConfirm={() => {
          const c = deleting;
          setDeleting(null);
          if (c) void deleteConstraint(taskId, c.id);
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
