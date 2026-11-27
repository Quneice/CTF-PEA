import { useEffect, useState } from 'react';
import type { NdayPoc, NdayValidation } from '@/lib/ndayTypes';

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

export default function PocDetailCard({
  poc,
  loading,
  saving,
  validation,
  error,
  onSave,
  onValidate,
  onClose,
}: {
  poc: NdayPoc | null;
  loading: boolean;
  saving: boolean;
  validation: NdayValidation | null;
  error: string | null;
  onSave: (id: number, patch: { name: string; code: string; status: string }) => void;
  onValidate: (id: number) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('draft');

  useEffect(() => {
    if (!poc) return;
    setName(poc.name);
    setCode(poc.code ?? '');
    setStatus(poc.status);
  }, [poc?.id, poc?.name, poc?.status, poc?.code]);

  if (loading) return <p className="text-sm text-slate-400 dark:text-slate-500">POC 加载中…</p>;
  if (!poc) return null;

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
            {poc.source} · {poc.cve || '无 CVE'} · {poc.product || '未知产品'} · code {poc.code_hash.slice(0, 12)}…
          </p>
        </div>
        <button
          type="button"
          className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={onClose}
        >
          关闭详情
        </button>
      </div>

      <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
        POC 代码（Python 3 标准库；--target/--proxy/--json）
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
    </section>
  );
}
