import Select from '@/components/common/Select';
import type { AssetCategory, Company, NetworkPivotOption, NetworkSegmentOption } from '@/lib/types';
import type { AssetFilters } from '@/stores/useAssetsStore';

// 资产库结构化筛选条:存活/在线状态 / 活跃度 / 分类 / 内外网 / 路径 / 权限据点 / 公司 / 安全域 / 跳板。
// 这些条件会与 DSL 输入框里的表达式在 store 里用 AND 合并。
export default function AssetFilterBar({
  filters,
  companies,
  segments,
  pivots,
  categories,
  onChange,
  onClear,
}: {
  filters: AssetFilters;
  companies: Company[];
  segments: NetworkSegmentOption[];
  pivots: NetworkPivotOption[];
  categories: AssetCategory[];
  onChange: (patch: Partial<AssetFilters>) => void;
  onClear: () => void;
}) {
  const active =
    !!filters.status ||
    !!filters.importance ||
    !!filters.onlineStatus ||
    !!filters.activityLevel ||
    filters.categoryId > 0 ||
    !!filters.networkPosition ||
    !!filters.accessPathStatus ||
    filters.hasPrivilege ||
    filters.hasFoothold ||
    filters.companyId > 0 ||
    filters.segmentId > 0 ||
    filters.pivotId > 0;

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
      <div className="w-28">
        <Select
          value={filters.onlineStatus}
          placeholder="在线状态"
          options={[
            { value: 'online', label: '在线' },
            { value: 'offline', label: '离线' },
            { value: 'unknown', label: '未知' },
          ]}
          onChange={(v) => onChange({ onlineStatus: v as AssetFilters['onlineStatus'] })}
        />
      </div>
      <div className="w-28">
        <Select
          value={filters.activityLevel}
          placeholder="活跃度"
          options={[
            { value: 'high', label: '高' },
            { value: 'medium', label: '中' },
            { value: 'low', label: '低' },
          ]}
          onChange={(v) => onChange({ activityLevel: v as AssetFilters['activityLevel'] })}
        />
      </div>
      <div className="w-36">
        <Select
          value={String(filters.categoryId || '')}
          placeholder="资产分类"
          options={categories.map((c) => ({ value: String(c.id), label: c.name }))}
          onChange={(v) => onChange({ categoryId: Number(v) || 0 })}
        />
      </div>
      <div className="w-28">
        <Select
          value={filters.networkPosition}
          placeholder="内外网"
          options={[
            { value: 'external', label: '外网' },
            { value: 'internal', label: '内网' },
            { value: 'unknown', label: '未知' },
          ]}
          onChange={(v) => onChange({ networkPosition: v as AssetFilters['networkPosition'] })}
        />
      </div>
      <div className="w-32">
        <Select
          value={filters.accessPathStatus}
          placeholder="跨域状态"
          options={[
            { value: 'available', label: '可用' },
            { value: 'in_use', label: '使用中' },
            { value: 'testing', label: '测试中' },
            { value: 'failed', label: '失败' },
            { value: 'closed', label: '已关闭' },
          ]}
          onChange={(v) => onChange({ accessPathStatus: v })}
        />
      </div>
      <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
        <input
          type="checkbox"
          checked={filters.hasPrivilege}
          onChange={(e) => onChange({ hasPrivilege: e.target.checked })}
        />
        已获权限
      </label>
      <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
        <input
          type="checkbox"
          checked={filters.hasFoothold}
          onChange={(e) => onChange({ hasFoothold: e.target.checked })}
        />
        有据点
      </label>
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
