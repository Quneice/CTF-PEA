import { useEffect, useState } from "react";
import Tabs from "@/components/common/Tabs";
import EmptyState from "@/components/common/EmptyState";
import AttackTimeline from "@/components/asset/AttackTimeline";
import PrivilegeFootholdPanel from "@/components/asset/PrivilegeFootholdPanel";
import { useAssetOpsStore } from "@/stores/useAssetOpsStore";

export default function AssetOpsPage() {
  const privileges = useAssetOpsStore((s) => s.privileges);
  const footholds = useAssetOpsStore((s) => s.footholds);
  const attackSteps = useAssetOpsStore((s) => s.attackSteps);
  const loading = useAssetOpsStore((s) => s.loading);
  const error = useAssetOpsStore((s) => s.error);
  const loadForTask = useAssetOpsStore((s) => s.loadForTask);
  const [tab, setTab] = useState("privileges");
  const [taskId, setTaskId] = useState(() => {
    const raw = new URLSearchParams(window.location.search).get("task_id");
    return raw ? Number(raw) : 0;
  });

  useEffect(() => {
    if (taskId > 0) void loadForTask(taskId);
  }, [taskId, loadForTask]);

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">权限 / 据点 / 时间线</h1>
        <span className="text-xs text-slate-400">按任务汇总的攻防运营对象</span>
        <label className="ml-auto text-xs text-slate-500">
          任务 id
          <input
            type="number"
            min={0}
            value={taskId || ""}
            onChange={(e) => setTaskId(Number(e.target.value) || 0)}
            className="ml-1 w-24 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
      </header>
      <Tabs
        tabs={[
          { key: "privileges", label: `权限 ${privileges.length}` },
          { key: "footholds", label: `据点 ${footholds.length}` },
          { key: "timeline", label: `时间线 ${attackSteps.length}` },
        ]}
        active={tab}
        onChange={setTab}
      />
      {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/40">{error}</p> : null}
      {loading ? <div className="h-32 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" /> : null}
      {!loading && taskId <= 0 ? <EmptyState title="请输入任务 id" hint="权限/据点/时间线都按任务归属。" /> : null}
      {!loading && taskId > 0 && tab === "privileges" ? (
        <PrivilegeFootholdPanel privileges={privileges} footholds={[]} />
      ) : null}
      {!loading && taskId > 0 && tab === "footholds" ? (
        <PrivilegeFootholdPanel privileges={[]} footholds={footholds} />
      ) : null}
      {!loading && taskId > 0 && tab === "timeline" ? <AttackTimeline steps={attackSteps} /> : null}
    </div>
  );
}
