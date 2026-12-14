import { useEffect, useState } from "react";
import AccessPathPanel from "@/components/asset/AccessPathPanel";
import ResizableTable from "@/components/common/ResizableTable";
import PrivilegeFootholdPanel from "@/components/asset/PrivilegeFootholdPanel";
import type { TaskAssetContextRow } from "@/lib/api";
import { getTaskAssetContext } from "@/lib/api";
import { useAccessPathsStore } from "@/stores/useAccessPathsStore";
import { useAssetOpsStore } from "@/stores/useAssetOpsStore";
import type { TaskTabProps } from "./tabRegistry";

export default function AssetOpsTab({ taskId }: TaskTabProps) {
  const id = Number(taskId) || 0;
  const paths = useAccessPathsStore((s) => s.items);
  const loadPaths = useAccessPathsStore((s) => s.load);
  const privileges = useAssetOpsStore((s) => s.privileges);
  const footholds = useAssetOpsStore((s) => s.footholds);
  const loadForTask = useAssetOpsStore((s) => s.loadForTask);
  const [context, setContext] = useState<TaskAssetContextRow[]>([]);

  useEffect(() => {
    if (id <= 0) return;
    void loadPaths({ task_id: id, limit: 200 });
    void loadForTask(id, 200);
    void getTaskAssetContext(id)
      .then(setContext)
      .catch(() => setContext([]));
  }, [id, loadPaths, loadForTask]);

  if (id <= 0) return <p className="p-4 text-sm text-slate-400">任务 id 无效</p>;

  return (
    <div className="space-y-4 p-4">
      <section>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">任务资产上下文</h3>
        {context.length === 0 ? (
          <p className="text-xs text-slate-400">暂无资产上下文</p>
        ) : (
          <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <ResizableTable tableId="asset-ops" className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900">
                <tr>
                  <th className="px-3 py-2">资产</th>
                  <th className="px-3 py-2">类型</th>
                  <th className="px-3 py-2">网络位置</th>
                  <th className="px-3 py-2">攻防状态</th>
                  <th className="px-3 py-2">路径</th>
                  <th className="px-3 py-2">来源</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {context.map((row) => (
                  <tr key={row.asset_id}>
                    <td className="px-3 py-2 font-mono text-xs">{row.ip || row.domain || row.url || `#${row.asset_id}`}</td>
                    <td className="px-3 py-2 text-xs">{row.asset_type}</td>
                    <td className="px-3 py-2 text-xs">{row.network_position}</td>
                    <td className="px-3 py-2 text-xs">{row.engagement_state}</td>
                    <td className="px-3 py-2 text-xs">{row.access_path_id ? `#${row.access_path_id}` : "—"}</td>
                    <td className="px-3 py-2 text-xs text-slate-400">{row.source_summary || row.source || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </ResizableTable>
          </div>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">访问路径</h3>
        <AccessPathPanel paths={paths} />
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">权限与据点</h3>
        <PrivilegeFootholdPanel privileges={privileges} footholds={footholds} />
      </section>
    </div>
  );
}
