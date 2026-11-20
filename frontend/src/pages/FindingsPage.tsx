import { useEffect } from 'react';
import { Bug } from 'lucide-react';
import FindingsFilter from '@/components/finding/FindingsFilter';
import FindingsTable from '@/components/finding/FindingsTable';
import { useFindingsStore } from '@/stores/useFindingsStore';

// 全局发现页:独立 findings 表(任务删除后依然保留),分页+筛选。
export default function FindingsPage() {
  const { items, total, page, pageSize, severityFilter, statusFilter, query, loading, error, load } =
    useFindingsStore();
  const { setSeverityFilter, setStatusFilter, setQuery, setPage } = useFindingsStore();

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4 p-6">
      <h1 className="text-lg font-semibold">漏洞发现</h1>
      <FindingsFilter
        severity={severityFilter}
        status={statusFilter}
        query={query}
        onSeverity={setSeverityFilter}
        onStatus={setStatusFilter}
        onQuery={setQuery}
        onSearch={() => void load()}
      />

      {error && <p className="text-sm text-red-500">{error}</p>}
      {loading && items.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <Bug className="mx-auto mb-2 h-8 w-8 opacity-40" />
          还没有漏洞发现。
        </div>
      ) : (
        <>
          <FindingsTable items={items} />
          {/* 分页 */}
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-500 dark:text-slate-400">
              共 {total} 条 · 第 {page}/{totalPages} 页
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  setPage(page - 1);
                  void load();
                }}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs disabled:opacity-40 dark:border-slate-700"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => {
                  setPage(page + 1);
                  void load();
                }}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs disabled:opacity-40 dark:border-slate-700"
              >
                下一页
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
