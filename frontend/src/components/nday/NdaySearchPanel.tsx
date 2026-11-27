import { BookOpen } from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import type { NdayDocSummary } from '@/lib/ndayTypes';

export interface NdaySearchPanelProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSearch: () => void;
  category: string;
  vendor: string;
  source: string;
  onCategoryChange: (value: string) => void;
  onVendorChange: (value: string) => void;
  onSourceChange: (value: string) => void;
  results: NdayDocSummary[];
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onOpen: (id: number) => void;
  loading: boolean;
  error: string | null;
}

const SOURCE_LABEL: Record<string, string> = {
  writeup: '复现文档',
  template: 'nuclei 模板',
};

export default function NdaySearchPanel(props: NdaySearchPanelProps) {
  const totalPages = Math.max(1, Math.ceil(props.total / props.pageSize));
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <DebouncedSearch
            value={props.query}
            onChange={props.onQueryChange}
            onSearch={props.onSearch}
            placeholder="搜索 CVE / 产品 / 漏洞关键词"
          />
        </div>
        <input
          aria-label="分类过滤"
          className="input w-40"
          value={props.category}
          onChange={(e) => props.onCategoryChange(e.target.value)}
          placeholder="分类过滤"
        />
        <input
          aria-label="厂商过滤"
          className="input w-40"
          value={props.vendor}
          onChange={(e) => props.onVendorChange(e.target.value)}
          placeholder="厂商过滤"
        />
        <select
          aria-label="来源过滤"
          className="input w-36"
          value={props.source}
          onChange={(e) => props.onSourceChange(e.target.value)}
        >
          <option value="">全部来源</option>
          <option value="writeup">复现文档</option>
          <option value="template">nuclei 模板</option>
        </select>
        <button
          type="button"
          className="rounded-md bg-slate-800 px-3 py-2 text-sm text-white hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600"
          onClick={props.onSearch}
        >
          筛选
        </button>
      </div>

      {props.error && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {props.error}
        </div>
      )}

      {props.loading && props.results.length === 0 ? (
        <p className="text-sm text-slate-400 dark:text-slate-500">搜索中…</p>
      ) : props.results.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="没有匹配的 Nday 文档"
          hint="确认根目录已保存并完成索引，或换一个 CVE / 产品关键词。"
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">标题</th>
                <th className="px-4 py-2.5 font-medium">CVE</th>
                <th className="px-4 py-2.5 font-medium">厂商</th>
                <th className="px-4 py-2.5 font-medium">分类</th>
                <th className="px-4 py-2.5 font-medium">来源</th>
              </tr>
            </thead>
            <tbody>
              {props.results.map((item) => (
                <tr
                  key={item.id}
                  className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40"
                  onClick={() => props.onOpen(item.id)}
                >
                  <td className="max-w-[28rem] px-4 py-2.5">
                    <button
                      type="button"
                      className="block max-w-full truncate text-left font-medium hover:text-emerald-600 dark:hover:text-emerald-400"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onOpen(item.id);
                      }}
                    >
                      {item.title}
                    </button>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">{item.excerpt}</p>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">{item.cve || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">{item.vendor || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">{item.category || '—'}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                    {SOURCE_LABEL[item.source] ?? item.source}
                    {item.has_related && <span className="ml-1 rounded bg-sky-500/10 px-1 text-sky-600 dark:text-sky-400">含附件</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination page={props.page} totalPages={totalPages} onPage={props.onPage} total={props.total} />
    </section>
  );
}
