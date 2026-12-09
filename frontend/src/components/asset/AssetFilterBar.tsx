import Select from '@/components/common/Select';
import type { Company, NetworkPivotOption, NetworkSegmentOption } from '@/lib/types';
import type { AssetFilters } from '@/stores/useAssetsStore';

// 资产库结构化筛选条:存活状态 / 重要性 / 公司 / 安全域 / 跳板。
// 这些条件会与 DSL 输入框里的表达式在 store 里用 AND 合并。
export default function AssetFilterBar({
  filters,
  companies,
  segments,
  pivots,
  onChange,
  onClear,
}: {
  filters: AssetFilters;
  companies: Company[];
  segments: NetworkSegmentOption[];
  pivots: NetworkPivotOption[];
  onChange: (patch: Partial<AssetFilters>) => void;
  onClear: () => void;
}) {
  const active =
    !!filters.status || !!filters.importance || filters.companyId > 0 || filters.segmentId > 0 || filters.pivotId > 0;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5 dark:border-slate-800 dark:bg-slate-900/40">
      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">筛选</span>
      <div className="w-28">
        <Select
          value={filters.status}
          placeholder="存活状态"
          options={[
            { value: 'alive', label: '存活' },
            { value: 'offline', label: '离线' },
          ]}
          onChange={(v) => onChange({ status: v as AssetFilters['status'] })}
        />
      </div>
      <div className="w-28">
        <Select
          value={filters.importance}
          placeholder="重要性"
          options={[
            { value: 'high', label: '高' },
            { value: 'medium', label: '中' },
            { value: 'low', label: '低' },
          ]}
          onChange={(v) => onChange({ importance: v as AssetFilters['importance'] })}
        />
      </div>
      <div className="w-40">
        <Select
          value={String(filters.companyId || '')}
          placeholder="所属公司"
          options={companies.map((c) => ({ value: String(c.id), label: c.name }))}
          onChange={(v) => onChange({ companyId: Number(v) || 0 })}
        />
      </div>
      <div className="w-52">
        <Select
          value={String(filters.segmentId || '')}
          placeholder="安全域"
          options={segments.map((s) => ({
            value: String(s.id),
            label: `${s.label || s.cidr}${s.layer ? ` · ${s.layer}` : ''}`,
          }))}
          onChange={(v) => onChange({ segmentId: Number(v) || 0 })}
        />
      </div>
      <div className="w-56">
        <Select
          value={String(filters.pivotId || '')}
          placeholder="跳板 / 隧道"
          options={pivots.map((p) => ({
            value: String(p.id),
            label: `#${p.id} ${p.kind || 'pivot'}${p.status ? ` · ${p.status}` : ''}${p.targetCidr ? ` · ${p.targetCidr}` : ''}`,
          }))}
          onChange={(v) => onChange({ pivotId: Number(v) || 0 })}
        />
      </div>
      {active && (
        <button
          type="button"
          onClick={onClear}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          清除筛选
        </button>
      )}
    </div>
  );
}
