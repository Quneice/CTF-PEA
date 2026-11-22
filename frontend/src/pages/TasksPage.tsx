import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ListChecks, MessageSquare, Pause, Play, Plus, Trash2 } from 'lucide-react';
import StatusBadge from '@/components/common/StatusBadge';
import { useTasksStore, type StatusFilter } from '@/stores/useTasksStore';

// 任务列表:状态筛选条 + 列表 + 建任务向导(Phase 1 最小集)。
export default function TasksPage() {
  const { visibleTasks, statusCounts, statusFilter, loading, error, load, setStatusFilter, control, remove } =
    useTasksStore();
  const [wizardOpen, setWizardOpen] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  const filters: { key: StatusFilter; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'created', label: '已创建' },
    { key: 'running', label: '运行中' },
    { key: 'paused', label: '已暂停' },
    { key: 'done', label: '已完成' },
    { key: 'failed', label: '失败' },
  ];

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">任务</h1>
        <button
          type="button"
          onClick={() => setWizardOpen(true)}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          新建任务
        </button>
      </div>

      {/* 状态筛选 */}
      <div className="flex flex-wrap gap-2">
        {filters.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setStatusFilter(key)}
            className={`rounded-full px-3 py-1 text-xs ${
              statusFilter === key
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {label} {statusCounts[key]}
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}
      {loading && visibleTasks.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
      ) : visibleTasks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <ListChecks className="mx-auto mb-2 h-8 w-8 opacity-40" />
          暂无任务,点击「新建任务」开始。
        </div>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {visibleTasks.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <Link to={`/tasks/${t.id}`} className="truncate text-sm font-medium hover:text-emerald-600">
                  {t.name}
                </Link>
                <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  {t.goal || t.description || '—'} · 目标 {t.goalsMet}/{t.goalsTotal} · 漏洞 {t.findingsTotal}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <StatusBadge status={t.status} />
                {t.status === 'running' ? (
                  <button
                    type="button"
                    title="暂停"
                    onClick={() => void control(t.id, 'pause')}
                    className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Pause className="h-4 w-4" />
                  </button>
                ) : t.status === 'paused' ? (
                  <button
                    type="button"
                    title="恢复"
                    onClick={() => void control(t.id, 'resume')}
                    className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Play className="h-4 w-4" />
                  </button>
                ) : null}
                <Link
                  to={`/chat?task=${t.id}`}
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="对话"
                >
                  <MessageSquare className="h-4 w-4" />
                </Link>
                <button
                  type="button"
                  title="删除"
                  onClick={() => {
                    if (confirm(`确认删除任务「${t.name}」?`)) void remove(t.id);
                  }}
                  className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-500"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {wizardOpen && <CreateWizard onClose={() => setWizardOpen(false)} />}
    </div>
  );
}

function CreateWizard({ onClose }: { onClose: () => void }) {
  const createTask = useTasksStore((s) => s.createTask);
  const storeError = useTasksStore((s) => s.error);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [goal, setGoal] = useState('');
  const [seedFirstIntent, setSeedFirstIntent] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    const ok = await createTask({ name, description, goal, seedFirstIntent });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 className="text-base font-semibold">新建渗透测试任务</h2>
        <Field label="任务名称(可空)">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="input"
            placeholder="未命名任务"
          />
        </Field>
        <Field label="任务描述(目标环境/背景)">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="input min-h-[72px]"
            placeholder="例如:对 10.0.0.0/24 网段授权测试…"
          />
        </Field>
        <Field label="任务目标">
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            className="input min-h-[60px]"
            placeholder="例如:获取内网域控权限"
          />
        </Field>
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={seedFirstIntent}
            onChange={(e) => setSeedFirstIntent(e.target.checked)}
            className="accent-emerald-600"
          />
          创建后立即下发种子意图(跳过首轮规划,CTF 常用)
        </label>
        {storeError && <p className="text-sm text-red-500">{storeError}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            取消
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            创建
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-sm text-slate-600 dark:text-slate-300">{label}</label>
      {children}
    </div>
  );
}
