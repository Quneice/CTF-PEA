import ResizableTable from '@/components/common/ResizableTable';
import PocDetailCard from '@/components/nday/PocDetailCard';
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

export default function PocLibraryPanel({
  pocs,
  loading,
  error,
  selected,
  pocLoading,
  saving,
  validation,
  pocError,
  deleting,
  runs,
  runsLoading,
  running,
  runResult,
  runsError,
  filters,
  canExport,
  exporting,
  exportMessage,
  onReload,
  onOpen,
  onSave,
  onDelete,
  onValidate,
  onRun,
  onClose,
  onFilterChange,
  onExport,
}: {
  pocs: NdayPoc[];
  loading: boolean;
  error: string | null;
  selected: NdayPoc | null;
  pocLoading: boolean;
  saving: boolean;
  validation: NdayValidation | null;
  pocError: string | null;
  deleting?: boolean;
  runs: NdayPocRun[];
  runsLoading: boolean;
  running: boolean;
  runResult: NdayPocRun | null;
  runsError: string | null;
  filters: { language: string; category: string; vendor: string };
  canExport: boolean;
  exporting: boolean;
  exportMessage: string | null;
  onReload: () => void;
  onOpen: (id: number) => void;
  onSave: (id: number, patch: { name: string; code: string; status: string }) => void;
  onDelete?: (id: number) => void;
  onValidate: (id: number) => void;
  onRun: (id: number, body: { task_id: number; target: string; timeout_ms: number }) => void;
  onClose: () => void;
  onFilterChange: (patch: Partial<{ language: string; category: string; vendor: string }>) => void;
  onExport: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          AI 生成或手工维护的 POC；静态校验通过且状态为「可用」后，Agent 才能受控调用。
        </p>
        <div className="flex items-center gap-2">
          {canExport && (
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              onClick={onExport}
              disabled={exporting}
            >
              {exporting ? '导出中…' : '导出…'}
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={onReload}
          >
            刷新
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          aria-label="POC 语言筛选"
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          value={filters.language}
          onChange={(e) => onFilterChange({ language: e.target.value })}
        >
          <option value="">全部语言</option>
          <option value="python">Python</option>
          <option value="nuclei">Nuclei</option>
        </select>
        <input
          aria-label="POC 分类筛选"
          className="w-36 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          placeholder="分类"
          value={filters.category}
          onChange={(e) => onFilterChange({ category: e.target.value })}
        />
        <input
          aria-label="POC 厂商筛选"
          className="w-36 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          placeholder="厂商"
          value={filters.vendor}
          onChange={(e) => onFilterChange({ vendor: e.target.value })}
        />
        {exportMessage && <span className="text-emerald-600 dark:text-emerald-400">{exportMessage}</span>}
      </div>

      {error && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {error}
        </div>
      )}

      {loading && pocs.length === 0 ? (
        <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>
      ) : pocs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-400 dark:border-slate-700 dark:text-slate-500">
          暂无 POC。在文档详情点击「AI 生成 POC」创建第一个。
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <ResizableTable tableId="poc-library" className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">名称</th>
                <th className="px-4 py-2.5 font-medium">编号</th>
                <th className="px-4 py-2.5 font-medium">分类</th>
                <th className="px-4 py-2.5 font-medium">厂商</th>
                <th className="px-4 py-2.5 font-medium">语言</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">CVE</th>
                <th className="px-4 py-2.5 font-medium">运行次数</th>
              </tr>
            </thead>
            <tbody>
              {pocs.map((poc) => (
                <tr
                  key={poc.id}
                  className={`cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40 ${
                    selected?.id === poc.id ? 'bg-slate-50 dark:bg-slate-800/40' : ''
                  }`}
                  onClick={() => onOpen(poc.id)}
                >
                  <td className="px-4 py-2.5 font-medium">{poc.name}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">{poc.nd_code || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">{poc.category || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">{poc.vendor || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                    {poc.language === 'nuclei' ? 'Nuclei' : 'Python'}
                  </td>
                  <td className="px-4 py-2.5 text-xs">
                    <span className={`rounded-full px-2 py-0.5 ${STATUS_CLASS[poc.status] ?? STATUS_CLASS.draft}`}>
                      {STATUS_LABEL[poc.status] ?? poc.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">{poc.cve || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">{poc.run_count}</td>
                </tr>
              ))}
            </tbody>
          </ResizableTable>
        </div>
      )}

      {selected && (
        <PocDetailCard
          poc={selected}
          loading={pocLoading}
          saving={saving}
          validation={validation}
          error={pocError}
          deleting={deleting}
          runs={runs}
          runsLoading={runsLoading}
          running={running}
          runResult={runResult}
          runsError={runsError}
          onSave={onSave}
          onDelete={onDelete}
          onValidate={onValidate}
          onRun={onRun}
          onClose={onClose}
        />
      )}
    </section>
  );
}
