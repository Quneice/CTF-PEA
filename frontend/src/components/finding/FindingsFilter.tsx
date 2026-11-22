import { Search } from 'lucide-react';
import FindingDateFilter from '@/components/finding/FindingDateFilter';

// 筛选条:严重度/状态下拉 + 日期范围(可选)+ 关键词检索。
export default function FindingsFilter({
  severity,
  status,
  query,
  onSeverity,
  onStatus,
  onQuery,
  onSearch,
  dateFrom,
  dateTo,
  onDateRange,
}: {
  severity: string;
  status: string;
  query: string;
  onSeverity: (v: string) => void;
  onStatus: (v: string) => void;
  onQuery: (v: string) => void;
  onSearch: () => void;
  /** 日期筛选(RFC3339;缺省不渲染,保留 Phase 1 行为) */
  dateFrom?: string;
  dateTo?: string;
  onDateRange?: (from: string, to: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={severity}
        onChange={(e) => {
          onSeverity(e.target.value);
          onSearch();
        }}
        className="input max-w-32"
      >
        <option value="">全部严重度</option>
        <option value="critical">严重</option>
        <option value="high">高危</option>
        <option value="medium">中危</option>
        <option value="low">低危</option>
      </select>
      <select
        value={status}
        onChange={(e) => {
          onStatus(e.target.value);
          onSearch();
        }}
        className="input max-w-36"
      >
        <option value="">全部状态</option>
        <option value="pending">待处理</option>
        <option value="in_progress">处理中</option>
        <option value="confirmed">已确认</option>
        <option value="resolved">已解决</option>
        <option value="fixed">已修复</option>
        <option value="false_positive">误报</option>
        <option value="ignored">已忽略</option>
        <option value="duplicate">重复</option>
        <option value="risk_accepted">风险接受</option>
      </select>
      {onDateRange && (
        <FindingDateFilter
          from={dateFrom ?? ''}
          to={dateTo ?? ''}
          onChange={(from, to) => {
            onDateRange(from, to);
            onSearch();
          }}
        />
      )}
      <div className="relative min-w-48 flex-1">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSearch();
          }}
          placeholder="检索名称/类型/摘要…"
          className="input pl-8"
        />
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
      >
        查询
      </button>
    </div>
  );
}
