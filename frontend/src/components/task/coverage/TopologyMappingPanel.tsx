import { useEffect, useRef } from "react";
import { Loader2, Network, RefreshCw } from "lucide-react";
import { useCoverageStore, type MappingState } from "@/stores/useCoverageStore";
import { useToastStore } from "@/stores/useToastStore";

// 拓扑映射面板:POST /tasks/{id}/topology-mapping 触发 asset_mapper 会话,
// store 内轮询 status 至 running:false;此处只呈现状态并在终态弹 toast。

const STATE_TEXT: Record<MappingState, string> = {
  idle: "未运行",
  starting: "正在启动梳理会话…",
  running: "网络拓扑梳理进行中…",
  done: "梳理已完成",
  failed: "启动失败",
};

export default function TopologyMappingPanel() {
  const mappingState = useCoverageStore((s) => s.mappingState);
  const startTopologyMapping = useCoverageStore((s) => s.startTopologyMapping);
  const push = useToastStore((s) => s.push);

  // 终态通知:对比上一状态,避免重复弹
  const prevState = useRef<MappingState>(mappingState);
  useEffect(() => {
    if (prevState.current !== mappingState) {
      if (mappingState === "done") push("网络拓扑梳理已完成,结果可在播报板/会话中查看。", "success");
      if (mappingState === "failed") push("拓扑梳理会话启动失败,请确认 Agent 已启用。", "error");
      prevState.current = mappingState;
    }
  }, [mappingState, push]);

  const busy = mappingState === "starting" || mappingState === "running";

  return (
    <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300">
        <Network className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-slate-700 dark:text-slate-200">网络拓扑梳理</div>
        <div
          className={`truncate text-[11px] ${
            mappingState === "running"
              ? "text-emerald-600 dark:text-emerald-400"
              : mappingState === "failed"
                ? "text-rose-600 dark:text-rose-400"
                : "text-slate-500 dark:text-slate-400"
          }`}
        >
          {STATE_TEXT[mappingState]}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void startTopologyMapping()}
        disabled={busy}
        title="触发拓扑映射 Agent 重新梳理网络拓扑"
        className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
        {busy ? "梳理中" : mappingState === "done" ? "重新梳理" : "开始梳理"}
      </button>
      {mappingState === "starting" && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
    </div>
  );
}
