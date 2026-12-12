import { Search } from 'lucide-react';
import FindingDateFilter from '@/components/finding/FindingDateFilter';
import { FINDING_STATUSES } from '@/stores/findingDto';

// 筛选条:严重度/状态下拉 + 日期范围(可选)+ 关键词检索。
export default function FindingsFilter({
  severity,
  status,
  vulnclass,
  vulnclasses,
  company,
  companies,
  query,
  onSeverity,
  onStatus,
  onVulnclass,
  onCompany,
  onQuery,
  onSearch,
  dateFrom,
  dateTo,
  onDateRange,
}: {
  severity: string;
  status: string;
  /** 漏洞类型 / PoC 类别精确筛选 */
  vulnclass?: string;
  /** 可选类别(来自 stats.vulnclasses) */
  vulnclasses?: string[];
  /** 按漏洞关联资产所属公司筛选(0 = 全部) */
  company?: number;
  companies?: Array<{ id: number; name: string }>;
  query: string;
  onSeverity: (v: string) => void;
  onStatus: (v: string) => void;
  onVulnclass?: (v: string) => void;
  onCompany?: (v: number) => void;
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
        {FINDING_STATUSES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      {onVulnclass && (
        <select
          aria-label="漏洞类型"
          value={vulnclass ?? ''}
          onChange={(e) => {
            onVulnclass(e.target.value);
            onSearch();
          }}
          className="input max-w-44"
        >
          <option value="">全部类型 / PoC</option>
          {(vulnclasses ?? []).map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
          {vulnclass && !(vulnclasses ?? []).includes(vulnclass) && (
            <option value={vulnclass}>{vulnclass}</option>
          )}
        </select>
      )}
      {onCompany && (
        <select
          aria-label="所属公司"
          value={company && company > 0 ? String(company) : ''}
          onChange={(e) => {
            onCompany(Number(e.target.value) || 0);
            onSearch();
          }}
          className="input max-w-40"
        >
          <option value="">全部公司</option>
          {(companies ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          {company != null && company > 0 && !(companies ?? []).some((c) => c.id === company) && (
            <option value={company}>#{company}(公司未加载)</option>
          )}
        </select>
      )}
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
