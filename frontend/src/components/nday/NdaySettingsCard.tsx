import type { NdayStatus } from '@/lib/ndayTypes';

export default function NdaySettingsCard({
  status,
  root,
  onRootChange,
  onSave,
  onReindex,
  saving,
}: {
  status: NdayStatus | null;
  root: string;
  onRootChange: (value: string) => void;
  onSave: () => void;
  onReindex: () => void;
  saving: boolean;
}) {
  const build = status?.build;
  const running = Boolean(build?.running);
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-72 flex-1 flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          Nday 库根目录
          <input
            aria-label="Nday 库根目录"
            className="input"
            value={root}
            onChange={(e) => onRootChange(e.target.value)}
            placeholder="例如 C:\Users\HP\Desktop\安全方向\漏洞复现案例"
          />
        </label>
        <button
          type="button"
          className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          onClick={onSave}
          disabled={saving}
        >
          {saving ? '保存中…' : '保存根目录'}
        </button>
        <button
          type="button"
          className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          onClick={onReindex}
          disabled={running || saving}
        >
          重建索引
        </button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        {running ? (
          <span>
            索引中：{build?.phase ?? '…'} {build?.done ?? 0}/{build?.total ?? 0}
            {build?.current ? ` · ${build.current}` : ''}
          </span>
        ) : (
          <span>
            索引就绪 · {status?.docs ?? 0} 篇文档 · {status?.pocs ?? 0} 个 POC
          </span>
        )}
        {build?.error && <span className="text-amber-600 dark:text-amber-400">{build.error}</span>}
        {status?.error && <span className="text-amber-600 dark:text-amber-400">{status.error}</span>}
      </div>
    </section>
  );
}
