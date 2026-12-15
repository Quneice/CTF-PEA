import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { TaskTabProps } from "./tabRegistry";
import Drawer from "@/components/common/Drawer";
import EmptyState from "@/components/common/EmptyState";
import AttackPathGraph from "@/components/graph/AttackPathGraph";
import { useAttackGraphStore } from "@/stores/useAttackGraphStore";
import type { AttackGraphKind, AttackGraphNode } from "@/lib/attackGraphTypes";

const POLL_MS = 20000;

const KIND_LABEL: Record<AttackGraphKind, string> = {
  external: "外部入口",
  asset: "目标资产",
  segment: "网络分段",
  pivot: "跳板/隧道",
  finding: "漏洞",
};

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-1.5 text-sm">
      <span className="w-16 shrink-0 text-slate-500 dark:text-slate-400">{label}</span>
      <span className="min-w-0 flex-1 break-words text-slate-900 dark:text-slate-100">{children}</span>
    </div>
  );
}

function NodeDetailDrawer({ node, onClose }: { node: AttackGraphNode | null; onClose: () => void }) {
  return (
    <Drawer open={node !== null} onClose={onClose} title={node ? `${KIND_LABEL[node.kind]} ${node.id}` : undefined} width="26rem">
      {node && (
        <div className="flex flex-col gap-3 text-sm">
          <div>
            <DetailRow label="类型">{KIND_LABEL[node.kind]}</DetailRow>
            <DetailRow label="名称">{node.label || "—"}</DetailRow>
            {node.sublabel && <DetailRow label="摘要">{node.sublabel}</DetailRow>}
            {node.ip && <DetailRow label="IP">{node.ip}</DetailRow>}
            {node.url && <DetailRow label="URL">{node.url}</DetailRow>}
            {node.port != null && <DetailRow label="端口">{node.port}</DetailRow>}
            {node.appName && <DetailRow label="应用">{node.appName}</DetailRow>}
            {node.networkPosition && <DetailRow label="网络位置">{node.networkPosition}</DetailRow>}
            {node.segmentLabel && <DetailRow label="网段">{node.segmentLabel}</DetailRow>}
            {node.accessKind && (
              <DetailRow label="访问">
                {node.accessKind}
                {node.accessPrivilege ? ` / ${node.accessPrivilege}` : ""}
              </DetailRow>
            )}
            {node.severity && <DetailRow label="严重度">{node.severity}</DetailRow>}
            {node.confidence && <DetailRow label="置信度">{node.confidence}</DetailRow>}
            {node.status && <DetailRow label="状态">{node.status}</DetailRow>}
            {node.findingCount != null && node.findingCount > 0 && (
              <DetailRow label="漏洞数">{node.findingCount}</DetailRow>
            )}
          </div>
          <p className="border-t border-slate-200 pt-3 text-xs text-slate-400 dark:border-slate-800">
            节点来自任务已登记的 network_paths / pivots / host_access / findings。
          </p>
        </div>
      )}
    </Drawer>
  );
}

export default function AttackPathTab({ taskId }: TaskTabProps) {
  const nodes = useAttackGraphStore((s) => s.nodes);
  const edges = useAttackGraphStore((s) => s.edges);
  const loading = useAttackGraphStore((s) => s.loading);
  const error = useAttackGraphStore((s) => s.error);
  const load = useAttackGraphStore((s) => s.load);
  const [selected, setSelected] = useState<AttackGraphNode | null>(null);

  useEffect(() => {
    void load(taskId);
    const timer = setInterval(() => void useAttackGraphStore.getState().refresh(), POLL_MS);
    return () => {
      clearInterval(timer);
      useAttackGraphStore.getState().clear();
    };
  }, [taskId, load]);

  if (loading && nodes.length === 0) {
    return (
      <div className="flex h-96 items-center justify-center text-slate-400 dark:text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (error && nodes.length === 0) {
    return <EmptyState title="攻击路径加载失败" hint={error} />;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 dark:text-slate-500">
        <span>
          {nodes.length > 0
            ? `${nodes.length} 个节点 · ${edges.length} 条边 · 每 20 秒自动刷新`
            : ""}
        </span>
        <span>入口 → 跳板 → 内网分段 → 目标，漏洞节点挂在对应资产上</span>
      </div>
      {nodes.length === 0 ? (
        <EmptyState
          title="暂无攻击路径数据"
          hint="Agent 登记 network_paths / pivots / host_access 后，这里会生成从入口到内网的完整攻击路线。"
        />
      ) : (
        <div className="h-[68vh] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
          <AttackPathGraph nodes={nodes} edges={edges} onNodeSelect={setSelected} height="100%" />
        </div>
      )}
      <NodeDetailDrawer node={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
