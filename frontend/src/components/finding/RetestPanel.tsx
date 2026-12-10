import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FlaskConical, RotateCcw } from 'lucide-react';
import Modal from '@/components/common/Modal';
import EmptyState from '@/components/common/EmptyState';
import { renderMarkdown } from '@/lib/markdown';
import { formatDate } from '@/lib/formatters';
import { useRetestsStore, type FindingRetest } from '@/stores/useRetestsStore';
import { useToastStore } from '@/stores/useToastStore';

// 漏洞复测面板(单漏洞):历史记录 + 发起复测对话框 + 进行中轮询。
// up:web/src/components/finding-retest-panel.tsx + finding-retest-dialog.tsx 桌面化。
// 被 详情 retests tab 与 全局 findings 页(Task 13)复用。
// 注:复测会话号渲染为 /chat?c=<id> 链接(终审 I-4,对齐上游 finding-retest-panel
// 的「查看会话」跳转);桌面 ChatPage 支持 ?c=<id> 恢复选中会话。

const STATUS_LABEL: Record<string, string> = {
  pending: '等待启动',
  running: '复测中',
  completed: '已完成',
  failed: '复测失败',
  stopped: '已停止',
};

const VERDICT_LABEL: Record<string, string> = {
  reproduced: '仍可复现',
  fixed: '已修复',
  inconclusive: '无法确认',
};

const ACTIVE_STATUSES = new Set(['pending', 'running']);

function retestActive(r: FindingRetest): boolean {
  return ACTIVE_STATUSES.has(r.status);
}

function VerdictBadge({ item }: { item: FindingRetest }) {
  const isReproduced = item.status === 'completed' && item.verdict === 'reproduced';
  const label = item.status === 'completed' && item.verdict ? VERDICT_LABEL[item.verdict] ?? item.verdict : STATUS_LABEL[item.status] ?? item.status;
  const cls = isReproduced
    ? 'bg-red-500/10 text-red-600 dark:text-red-400'
    : item.status === 'completed' && item.verdict === 'fixed'
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : 'bg-slate-500/10 text-slate-600 dark:text-slate-300';
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${cls}`}>{label}</span>;
}

export default function RetestPanel({
  findingId,
  findingName,
  readOnly = false,
  onCompleted,
}: {
  findingId: string;
  findingName?: string;
  /** 只读(如全局列表里仅展示记录)时不显示发起按钮 */
  readOnly?: boolean;
  /** 任一进行中的复测转为完成时回调(父级刷新业务数据) */
  onCompleted?: () => void;
}) {
  const { items, itemsError, itemsLoading, starting, startError, load, start } = useRetestsStore();
  const push = useToastStore((s) => s.push);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [notes, setNotes] = useState('');

  // 拉历史;有进行中的记录时 3s 轮询(与上游一致),全部结束自动停
  const activeSignature = items.filter(retestActive).map((r) => r.id).join(',');
  const prevActiveRef = useRef('');
  useEffect(() => {
    let alive = true;
    const hasActive = () => useRetestsStore.getState().items.some(retestActive);
    void load(findingId);
    const timer = setInterval(() => {
      if (!alive || itemsError) return;
      if (hasActive()) void load(findingId);
    }, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findingId]);

  // 进行中 → 已完成的迁移沿(active 集合从非空变空):通知父级刷新(如漏洞状态)
  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = activeSignature;
    if (prev !== '' && prev !== activeSignature && activeSignature === '') onCompleted?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSignature]);

  const running = items.find(retestActive);

  const submit = async () => {
    const created = await start(findingId, notes);
    if (created === null) return; // startError 已落 store,由面板展示
    setDialogOpen(false);
    setNotes('');
    push(created ? '复测已启动' : '该漏洞正在复测,可查看已有会话', created ? 'success' : 'info');
    void load(findingId);
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* 面板头 */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <FlaskConical className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            漏洞复测
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            在独立会话中验证当前状态,保留每次复测的结论与证据。
          </p>
        </div>
        {!readOnly && !running && (
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            disabled={itemsLoading || !!itemsError}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            发起复测
          </button>
        )}
      </div>

      {/* 记录列表 */}
      <div className="flex flex-col gap-3 p-4">
        {itemsError && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-500">
            <span>加载复测记录失败:{itemsError}</span>
            <button type="button" onClick={() => void load(findingId)} className="rounded border border-red-400 px-2 py-0.5 text-xs">
              重试
            </button>
          </div>
        )}
        {!itemsError && itemsLoading && items.length === 0 && (
          <div className="py-6 text-center text-sm text-slate-500">加载中…</div>
        )}
        {!itemsError && items.length === 0 && !itemsLoading && (
          <EmptyState title="暂无复测记录" hint="修复部署完成后,可发起复测并比较新旧证据。" />
        )}
        {items.map((item) => (
          <div key={item.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <div className="flex flex-wrap items-center gap-2">
              <VerdictBadge item={item} />
              <span className="text-xs text-slate-500 dark:text-slate-400">
                #{item.id} · {formatDate(item.createdAt)}
              </span>
              {item.conversationId != null ? (
                <Link
                  to={`/chat?c=${item.conversationId}`}
                  className="ml-auto shrink-0 text-xs text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  复测会话 #{item.conversationId}
                </Link>
              ) : (
                <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">会话已删除</span>
              )}
            </div>
            {item.status === 'completed' && item.summary && (
              <p className="whitespace-pre-wrap break-words text-sm">{item.summary}</p>
            )}
            {item.error && <p className="whitespace-pre-wrap break-words text-sm text-red-500">{item.error}</p>}
            {item.notes && (
              <p className="whitespace-pre-wrap break-words text-xs text-slate-500 dark:text-slate-400">
                补充说明:{item.notes}
              </p>
            )}
            {item.status === 'completed' && item.evidence && (
              <details className="min-w-0">
                <summary className="cursor-pointer text-sm">复测证据</summary>
                <div className="markdown-body mt-3 overflow-x-auto text-sm">{renderMarkdown(item.evidence)}</div>
              </details>
            )}
          </div>
        ))}
      </div>

      {/* 发起复测对话框 */}
      <Modal open={dialogOpen} onClose={() => !starting && setDialogOpen(false)} title={`复测漏洞 #${findingId}`}>
        <div className="space-y-3">
          {findingName && <p className="break-words text-sm font-medium">{findingName}</p>}
          <p className="text-xs text-slate-500 dark:text-slate-400">
            复测 Agent 将读取原证据和测试约束,在独立会话中执行针对性验证。复测成功完成且确认修复后,漏洞状态自动改为「已修复」。
          </p>
          <label className="block text-sm text-slate-600 dark:text-slate-300" htmlFor="retest-notes">
            补充说明(可选)
          </label>
          <textarea
            id="retest-notes"
            className="input min-h-20"
            value={notes}
            maxLength={4000}
            rows={4}
            disabled={starting}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="例如:使用原测试账号验证原接口;修复版本为 v2。"
          />
          {startError && <p className="text-xs text-red-500">发起复测失败:{startError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
              disabled={starting}
              onClick={() => setDialogOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
              disabled={starting}
              onClick={() => void submit()}
            >
              <RotateCcw className="h-4 w-4" />
              {starting ? '正在创建…' : '开始复测'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
