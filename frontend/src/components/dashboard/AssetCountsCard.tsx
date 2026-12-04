import { Link } from 'react-router-dom';
import { Network } from 'lucide-react';
import { ASSET_KINDS, ASSET_KIND_LABEL } from '@/lib/assetMappers';
import { useDashboardStore } from '@/stores/useDashboardStore';
import GradientEdge from './GradientEdge';

// 资产分布卡(Task 24 吸收上游 dashboard 资产分布区):
// GET /api/assets/counts 裸 map → 按固定类型顺序渲染占比条(15s 刷新)。
export default function AssetCountsCard() {
  const counts = useDashboardStore((s) => s.assetCounts);
  const rows = ASSET_KINDS.map((kind) => ({ kind, label: ASSET_KIND_LABEL[kind], count: counts[kind] ?? 0 })).filter(
    (r) => r.count > 0,
  );
  const max = Math.max(1, ...rows.map((r) => r.count));
  const total = rows.reduce((sum, r) => sum + r.count, 0);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-cyan-500 to-blue-600" />
      <div className="mb-3 flex items-center gap-1.5">
        <Network className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">资产分布</h2>
        <Link to="/assets" className="ml-auto text-xs text-emerald-600 hover:underline dark:text-emerald-400">
          查看全部 →
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">还没有资产入库</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.kind} className="flex items-center gap-2 text-xs">
              <span className="w-12 shrink-0 text-slate-500 dark:text-slate-400">{r.label}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${(r.count / max) * 100}%` }} />
              </div>
              <span className="w-8 shrink-0 text-right tabular-nums text-slate-500 dark:text-slate-400">{r.count}</span>
            </div>
          ))}
          <p className="border-t border-slate-100 pt-2 text-xs text-slate-400 dark:border-slate-800 dark:text-slate-500">
            共 {total} 个资产
          </p>
        </div>
      )}
    </section>
  );
}
