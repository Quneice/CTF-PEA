import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  page: number;
  totalPages: number;
  onPage: (page: number) => void;
  /** 数据总条数;缺省不渲染 */
  total?: number;
}

/** 分页条:上一页/下一页 + 页码展示 + 可选总数。 */
export default function Pagination({ page, totalPages, onPage, total }: PaginationProps) {
  const pages = Math.max(totalPages, 1);
  return (
    <div className="flex items-center justify-end gap-2 text-sm text-slate-500 dark:text-slate-400">
      {total != null && <span>共 {total} 条</span>}
      <span>
        第 {page} / {pages} 页
      </span>
      <button
        type="button"
        aria-label="上一页"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="rounded-md border border-slate-300 p-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      <button
        type="button"
        aria-label="下一页"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="rounded-md border border-slate-300 p-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
