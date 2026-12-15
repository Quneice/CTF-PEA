import { useEffect, useState } from 'react';
import ResizableTable from '@/components/common/ResizableTable';
import type { NdayPoc, NdayPocRun, NdayValidation } from '@/lib/ndayTypes';

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  ready: '可用',
  disabled: '已禁用',
  invalid: '校验未通过',
};

const STATUS_CLASS: Record<string, string> = {
  draft: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
  ready: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  disabled: 'bg-slate-500/10 text-slate-400',
  invalid: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
};

const RUN_STATUS_LABEL: Record<string, string> = {
  running: '运行中',
  ok: '完成',
  vulnerable: '存在漏洞',
  not_vulnerable: '未命中',
  error: '错误',
  timeout: '超时',
  denied: '已拒绝',
};

export default function PocDetailCard({
  poc,
  loading,
  saving,
  validation,
  error,
  deleting,
  runs,
  runsLoading,
  running,
  runResult,
  runsError,
  onSave,
  onDelete,
  onValidate,
  onRun,
  onClose,
}: {
  poc: NdayPoc | null;
  loading: boolean;
  saving: boolean;
  validation: NdayValidation | null;
  error: string | null;
  deleting?: boolean;
  runs: NdayPocRun[];
  runsLoading: boolean;
  running: boolean;
  runResult: NdayPocRun | null;
  runsError: string | null;
  onSave: (id: number, patch: { name: string; code: string; status: string }) => void;
  onDelete?: (id: number) => void;
  onValidate: (id: number) => void;
  onRun: (id: number, body: { task_id: number; target: string; timeout_ms: number }) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('draft');
  const [taskId, setTaskId] = useState('');
  const [target, setTarget] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('30000');

  useEffect(() => {
    if (!poc) return;
    setName(poc.name);
    setCode(poc.code ?? '');
    setStatus(poc.status);
  }, [poc?.id, poc?.name, poc?.status, poc?.code]);

  if (loading) return <p className="text-sm text-slate-400 dark:text-slate-500">POC 加载中…</p>;
  if (!poc) return null;

  const canRun = status === 'ready' && !running;

  const handleDelete = () => {
    if (!onDelete) return;
    if (!window.confirm(`确认删除 POC #${poc.id}「${poc.name}」？代码文件和运行记录会一并删除，且不可恢复。`)) return;
    onDelete(poc.id);
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="POC 名称"
              className="input max-w-md"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[status] ?? STATUS_CLASS.draft}`}>
              {STATUS_LABEL[status] ?? status}
            </span>
            <span className="text-xs text-slate-400 dark:text-slate-500">#{poc.id}</span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {poc.language === 'nuclei' ? 'Nuclei YAML' : 'Python'} · {poc.source} · {poc.cve || '无 CVE'} ·{' '}
            {poc.product || '未知产品'} · code {poc.code_hash.slice(0, 12)}…
          </p>
          {(poc.nd_code || poc.category || poc.vendor) && (
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
              {[poc.nd_code, poc.category, poc.vendor].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onDelete && (
            <button
              type="button"
              className="rounded-md border border-rose-300 px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/40 dark:text-rose-400 dark:hover:bg-rose-500/10"
              disabled={deleting}
              onClick={handleDelete}
            >
              {deleting ? '删除中…' : '删除 POC'}
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            onClick={onClose}
          >
            关闭详情
          </button>
        </div>
      </div>

      <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
        {poc.language === 'nuclei'
          ? 'Nuclei YAML 模板（Host 使用 {{Hostname}}；运行依赖 nuclei.exe）'
          : 'POC 代码（Python 3 标准库；--target/--proxy/--json）'}
        <textarea
          aria-label="POC 代码"
          className="min-h-80 w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800 outline-none focus:border-emerald-400 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          spellCheck={false}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="POC 状态"
          className="input w-36"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="draft">草稿</option>
          <option value="ready">可用</option>
          <option value="disabled">已禁用</option>
          <option value="invalid">校验未通过</option>
        </select>
        <button
          type="button"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
          disabled={saving}
          onClick={() => onSave(poc.id, { name, code, status })}
        >
          {saving ? '保存中…' : '保存'}
        </button>
        <button
          type="button"
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          onClick={() => onValidate(poc.id)}
        >
          重新校验
        </button>
      </div>

      {error && <p className="text-xs text-rose-500">{error}</p>}
      {validation && (
        <div className="text-xs">
          {validation.ok ? (
            <p className="text-emerald-600 dark:text-emerald-400">静态校验通过</p>
          ) : (
            <div className="text-rose-600 dark:text-rose-400">
              <p className="font-medium">静态校验未通过：</p>
              <ul className="mt-1 list-inside list-disc">
                {(validation.errors ?? []).map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          )}
          {(validation.warnings ?? []).length > 0 && (
            <ul className="mt-1 list-inside list-disc text-amber-600 dark:text-amber-400">
              {(validation.warnings ?? []).map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
        </div>
      )}

      <section className="border-t border-slate-200 pt-3 dark:border-slate-800">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            任务 ID
            <input
              aria-label="任务 ID"
              className="input w-28"
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              placeholder="123"
            />
          </label>
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            运行目标
            <input
              aria-label="运行目标"
              className="input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="http://127.0.0.1:8080"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
            超时(ms)
            <input
              aria-label="运行超时"
              className="input w-28"
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="rounded-md bg-slate-800 px-3 py-2 text-xs text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-700 dark:hover:bg-slate-600"
            disabled={!canRun}
            onClick={() =>
              onRun(poc.id, {
                task_id: Number(taskId),
                target,
                timeout_ms: Number(timeoutMs) || 30000,
              })
            }
          >
            {running ? '运行中…' : '运行 POC'}
          </button>
        </div>
        {status !== 'ready' && (
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">只有状态为「可用」的 POC 才能运行。</p>
        )}
        {runsError && <p className="mt-2 text-xs text-rose-500">{runsError}</p>}
        {runResult && (
          <div className="mt-2 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-800/50">
            <p>
              本次运行 #{runResult.id}：{RUN_STATUS_LABEL[runResult.status] ?? runResult.status}
            </p>
            {runResult.evidence && <p className="mt-1 whitespace-pre-wrap text-slate-600 dark:text-slate-300">{runResult.evidence}</p>}
            {runResult.stderr && <p className="mt-1 whitespace-pre-wrap text-rose-500">{runResult.stderr}</p>}
          </div>
        )}
        <div className="mt-3">
          <p className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-300">运行历史</p>
          {runsLoading ? (
            <p className="text-xs text-slate-400 dark:text-slate-500">加载中…</p>
          ) : runs.length === 0 ? (
            <p className="text-xs text-slate-400 dark:text-slate-500">暂无运行记录。</p>
          ) : (
            <ResizableTable tableId="poc-detail" className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-400 dark:text-slate-500">
                  <th className="py-1 font-medium">#</th>
                  <th className="py-1 font-medium">状态</th>
                  <th className="py-1 font-medium">目标</th>
                  <th className="py-1 font-medium">证据/错误</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id} className="border-t border-slate-100 dark:border-slate-800/60">
                    <td className="py-1 text-slate-400">{run.id}</td>
                    <td className="py-1">{RUN_STATUS_LABEL[run.status] ?? run.status}</td>
                    <td className="py-1 font-mono text-slate-500 [overflow-wrap:anywhere]">{run.target}</td>
                    <td className="py-1 text-slate-500 [overflow-wrap:anywhere]">{run.evidence || run.stderr || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </ResizableTable>
          )}
        </div>
      </section>
    </section>
  );
}
