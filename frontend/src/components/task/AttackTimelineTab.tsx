import { useEffect } from "react";
import AttackTimeline from "@/components/asset/AttackTimeline";
import { useAssetOpsStore } from "@/stores/useAssetOpsStore";
import type { TaskTabProps } from "./tabRegistry";

export default function AttackTimelineTab({ taskId }: TaskTabProps) {
  const id = Number(taskId) || 0;
  const steps = useAssetOpsStore((s) => s.attackSteps);
  const loading = useAssetOpsStore((s) => s.loading);
  const loadForTask = useAssetOpsStore((s) => s.loadForTask);

  useEffect(() => {
    if (id > 0) void loadForTask(id, 200);
  }, [id, loadForTask]);

  if (id <= 0) return <p className="p-4 text-sm text-slate-400">任务 id 无效</p>;
  return (
    <div className="p-4">
      {loading ? <div className="h-32 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" /> : null}
      {!loading ? <AttackTimeline steps={steps} /> : null}
    </div>
  );
}
