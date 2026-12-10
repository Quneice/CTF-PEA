import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { TaskTabProps } from '@/components/task/tabRegistry';
import { nodeSummary } from '@/components/graph/ExplorationGraph';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import ExplorationGraph from '@/components/graph/ExplorationGraph';
import { KIND_META, viewKind } from '@/lib/graphLayout';
import { useExplorationGraphStore } from '@/stores/useExplorationGraphStore';
import type { ExploreNode } from '@/lib/types';

// 探索链路 tab(对照 up:web/src/app/(main)/function/tasks/detail/_tabs/graph-tab.tsx):
// 20s 轮询全图(store 内按签名去抖,数据无变化不重建画布,拖拽不被轮询打断);
// 节点点击开 Drawer 详情(Task 4 Drawer,内容按 kind 展示 payload 关键字段)。

const POLL_MS = 20000;

/** 时间戳 → 本地展示(与总览 tab 同风格)。 */
function formatTs(ts: string): string {
  return ts ? ts.replace('T', ' ').slice(0, 19) : '—';
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-1.5 text-sm">
      <span className="w-16 shrink-0 text-slate-500 dark:text-slate-400">{label}</span>
      <span className="min-w-0 flex-1 break-words text-slate-900 dark:text-slate-100">{children}</span>
    </div>
  );
}

/** 节点详情 Drawer:按 kind 展示 payload 关键字段 + 基本信息行 + 原始 JSON。 */
function NodeDetailDrawer({ node, onClose }: { node: ExploreNode | null; onClose: () => void }) {
  const kind = node ? viewKind(node) : 'intent';
  const meta = KIND_META[kind];
  const showPriority = node?.kind === 'goal' || node?.kind === 'intent';
  let prettyPayload = '';
  if (node?.payload) {
    try {
      prettyPayload = JSON.stringify(JSON.parse(node.payload), null, 2);
    } catch {
      prettyPayload = node.payload;
    }
  }
  return (
    <Drawer open={node !== null} onClose={onClose} title={node ? `${meta.label} #${node.id}` : undefined} width="26rem">
      {node && (
        <div className="flex flex-col gap-4 text-sm">
          <div>
            <DetailRow label="类型">{meta.label}</DetailRow>
            <DetailRow label="状态">
              <span className="font-mono text-xs">{node.state || '—'}</span>
            </DetailRow>
            {showPriority && (
              <DetailRow label="优先级">
                <span className="tabular-nums">{node.priority}</span>
              </DetailRow>
            )}
            <DetailRow label="来源">
              <span className="font-mono text-xs">{node.origin || '—'}</span>
            </DetailRow>
            <DetailRow label="时间">{formatTs(node.ts)}</DetailRow>
            {node.inherited && node.sourceTaskId && (
              <DetailRow label="继承自">
                <span className="font-mono text-xs">任务 #{node.sourceTaskId}</span>
              </DetailRow>
            )}
            {node.deleteReason && (
              <DetailRow label="删除原因">{node.deleteReason}</DetailRow>
            )}
          </div>
          {nodeSummary(node) && (
            <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
              <h4 className="mb-1 text-xs font-medium text-slate-500 dark:text-slate-400">内容摘要</h4>
              <p className="whitespace-pre-wrap break-words leading-relaxed">{nodeSummary(node)}</p>
            </div>
          )}
          {prettyPayload && (
            <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
              <h4 className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">原始 payload</h4>
              <pre className="max-h-64 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap dark:border-slate-800 dark:bg-slate-800/50">
                {prettyPayload}
              </pre>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default function GraphTab({ taskId }: TaskTabProps) {
  const nodes = useExplorationGraphStore((s) => s.nodes);
  const edges = useExplorationGraphStore((s) => s.edges);
  const loading = useExplorationGraphStore((s) => s.loading);
  const error = useExplorationGraphStore((s) => s.error);
  const load = useExplorationGraphStore((s) => s.load);
  const [selected, setSelected] = useState<ExploreNode | null>(null);

  useEffect(() => {
    void load(taskId);
    const timer = setInterval(() => void useExplorationGraphStore.getState().refresh(), POLL_MS);
    return () => {
      clearInterval(timer);
      useExplorationGraphStore.getState().clear();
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
    return <EmptyState title="探索链路加载失败" hint={error} />;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-400 dark:text-slate-500">
        <span>
          {nodes.length > 0 ? `${nodes.length} 个节点 · ${edges.length} 条边 · 每 20 秒自动刷新` : ''}
        </span>
      </div>
      {nodes.length === 0 ? (
        <EmptyState title="暂无探索链路" hint="任务开始探索后,目标/意图/事实/漏洞的推导链路会在这里出图。" />
      ) : (
        <div className="h-[68vh] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
          <ExplorationGraph nodes={nodes} edges={edges} onNodeSelect={setSelected} height="100%" />
        </div>
      )}
      <NodeDetailDrawer node={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
