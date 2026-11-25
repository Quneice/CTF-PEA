import { useEffect, useState } from 'react';
import { Radio, Trash2 } from 'lucide-react';
import InflightCard from '@/components/llm/InflightCard';
import CodeBlock from '@/components/common/CodeBlock';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import { LLM_PAGE_SIZES, useLlmRecordsStore, type ModelTokenStat } from '@/stores/useLlmRecordsStore';
import { useToastStore } from '@/stores/useToastStore';
import { formatDate, formatTokens } from '@/lib/formatters';
import type { LlmRecord, LlmRecordDetail } from '@/lib/types';

// LLM 录制回放页。对照上游 web/src/app/(main)/function/llm-records/page.tsx(6997a46):
// 会话/模型/任务三筛选 + 分页 + 行详情(请求/响应,归一化视图与 provider HTTP 原文切换)+
// 按任务删除 + 录制开关(settings.llm_record,默认关)。
// 桌面版详情为右侧抽屉;新增按模型 token 汇总(GET /llm/records/by-model,llm_usage 台账)。

const PAGE_SIZE_OPTIONS = LLM_PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} 条/页` }));

function fmtLatency(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function StatusPill({ status }: { status: string }) {
  return status === 'ok' ? (
    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">OK</span>
  ) : (
    <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-xs text-red-600 dark:text-red-400">Error</span>
  );
}

export default function LlmRecordsPage() {
  const push = useToastStore((s) => s.push);
  const {
    items,
    total,
    page,
    pageSize,
    session,
    model,
    pickedTask,
    tasks,
    loading,
    error,
    recordEnabled,
    recordBusy,
    selected,
    detail,
    detailLoading,
    rawView,
    models,
    modelsTask,
    modelsLoading,
  } = useLlmRecordsStore();
  const {
    load,
    loadTasks,
    loadRecordEnabled,
    setRecording,
    select,
    setRawView,
    setSession,
    search,
    setModel,
    setPickedTask,
    setPage,
    setPageSize,
    deletePickedTask,
  } = useLlmRecordsStore();

  useEffect(() => {
    void load();
    void loadTasks();
    void loadRecordEnabled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const handleToggleRecording = (on: boolean) => {
    void setRecording(on).then((ok) => {
      if (ok) push(on ? 'LLM 录制已开启' : 'LLM 录制已关闭', 'success');
      else push('录制开关设置失败', 'error');
    });
  };

  const handleDelete = () => {
    setConfirmDeleteOpen(false);
    void deletePickedTask().then((ok) => {
      if (ok) push('该任务的录制记录已删除', 'success');
      else push('删除失败', 'error');
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 实时在途调用(1s 轮询,挂载即订阅、离开即停):卡住排查的入口视图 */}
      <InflightCard />

      {/* 标题行:录制开关在右 */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          <h1 className="text-lg font-semibold">LLM 记录</h1>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {total}
          </span>
        </div>
        <div className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 dark:border-slate-800">
          <Switch checked={recordEnabled} onChange={handleToggleRecording} disabled={recordBusy} />
          <span className={`text-xs font-medium ${recordEnabled ? '' : 'text-slate-500 dark:text-slate-400'}`}>
            {recordEnabled ? '录制开启' : '录制关闭'}
          </span>
        </div>
      </div>

      {/* 筛选条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56">
          <DebouncedSearch
            value={session}
            onChange={setSession}
            onSearch={(v) => void search(v)}
            placeholder="搜索会话 ID…"
          />
        </div>
        <input
          type="text"
          className="input w-48"
          value={model}
          placeholder="模型精确匹配"
          onChange={(e) => void setModel(e.target.value)}
        />
        <div className="w-64">
          <Select
            value={pickedTask}
            onChange={(v) => void setPickedTask(v)}
            placeholder="全部任务"
            options={tasks.map((t) => ({ value: t.taskId, label: `#${t.taskId}(${t.count} 条)` }))}
          />
        </div>
        <button
          type="button"
          disabled={!pickedTask}
          onClick={() => setConfirmDeleteOpen(true)}
          className="flex items-center gap-1.5 rounded-md border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
        >
          <Trash2 className="h-4 w-4" />
          删除该任务记录
        </button>
        <div className="w-28">
          <Select value={String(pageSize)} onChange={(v) => void setPageSize(Number(v))} options={PAGE_SIZE_OPTIONS} />
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400">
          {error}
        </div>
      )}

      {/* 表格 */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="px-4 py-2.5 font-medium">时间</th>
              <th className="px-4 py-2.5 font-medium">任务</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">Worker</th>
              <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Profile</th>
              <th className="px-4 py-2.5 font-medium">模型</th>
              <th className="px-4 py-2.5 font-medium">延迟</th>
              <th className="px-4 py-2.5 font-medium">Tokens</th>
              <th className="px-4 py-2.5 font-medium">状态</th>
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-sm text-slate-400 dark:text-slate-500">
                  加载中…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-6">
                  <EmptyState
                    icon={Radio}
                    title="暂无 LLM 记录"
                    hint="录制默认关闭;在右上角开启后,新的 LLM 调用会被记录。"
                  />
                </td>
              </tr>
            ) : (
              items.map((rec) => (
                <tr
                  key={rec.id}
                  onClick={() => void select(rec)}
                  className={`cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/50 ${
                    selected?.id === rec.id ? 'bg-emerald-500/5' : ''
                  }`}
                >
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                    {formatDate(rec.ts)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {rec.taskId ? `#${rec.taskId}` : '-'}
                  </td>
                  <td className="hidden px-4 py-2.5 md:table-cell">
                    <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      {rec.worker || '-'}
                    </span>
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs lg:table-cell">{rec.profileName || '-'}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{rec.model || '-'}</td>
                  <td className="px-4 py-2.5 text-xs">
                    <span className={rec.latencyMs > 30000 ? 'text-amber-500' : ''}>{fmtLatency(rec.latencyMs)}</span>
                  </td>
                  <td className="px-4 py-2.5 text-xs">
                    {formatTokens(rec.inputTokens)} / {formatTokens(rec.outputTokens)}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusPill status={rec.status} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Pagination page={page} totalPages={totalPages} total={total} onPage={(p) => void setPage(p)} />

      {/* 详情抽屉:请求/响应(归一化 JSON 或 provider 原文)+ 按模型 token 汇总 */}
      <Drawer open={selected !== null} onClose={() => void select(null)} title="调用详情" width="46rem">
        {selected && (
          <LlmRecordDetailPanel
            record={selected}
            detail={detail}
            detailLoading={detailLoading}
            rawView={rawView}
            models={models}
            modelsTask={modelsTask}
            modelsLoading={modelsLoading}
            onToggleRaw={() => setRawView(!rawView)}
          />
        )}
      </Drawer>

      <DeleteConfirm
        pickedTask={pickedTask}
        open={confirmDeleteOpen}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </div>
  );
}

/** 详情面板:头部徽章 + token 汇总 + 请求/响应双栏。 */
function LlmRecordDetailPanel({
  record,
  detail,
  detailLoading,
  rawView,
  models,
  modelsTask,
  modelsLoading,
  onToggleRaw,
}: {
  record: LlmRecord;
  detail: LlmRecordDetail | null;
  detailLoading: boolean;
  rawView: boolean;
  models: ModelTokenStat[];
  modelsTask: string;
  modelsLoading: boolean;
  onToggleRaw: () => void;
}) {
  const hasRaw = !!(detail?.rawRequest || detail?.rawResponse);
  // 开关保留用户选择,但旧记录无原文时禁用(而非静默回退,避免误以为原文一致)
  const showRaw = rawView && hasRaw;
  const reqText = showRaw ? (detail?.rawRequest ?? '') : (detail?.requestBody ?? '');
  const respText = showRaw ? (detail?.rawResponse ?? '') : (detail?.responseBody ?? '');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          #{record.id}
        </span>
        <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {record.profileName || '-'}
        </span>
        <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {record.model || '-'}
        </span>
        {record.taskId && (
          <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            任务 #{record.taskId}
          </span>
        )}
        <span className="text-xs text-slate-400 dark:text-slate-500">{formatDate(record.ts)}</span>
        <span className={`text-xs ${record.latencyMs > 30000 ? 'text-amber-500' : ''}`}>
          {fmtLatency(record.latencyMs)}
        </span>
        <StatusPill status={record.status} />
        <button
          type="button"
          disabled={!hasRaw}
          onClick={onToggleRaw}
          title={hasRaw ? '切换归一化视图 / provider 原文' : '该记录无原文(录制时未保存 HTTP 原文)'}
          className={`ml-auto rounded-md border px-2.5 py-1 text-xs ${
            showRaw
              ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
          } disabled:cursor-not-allowed disabled:opacity-40`}
        >
          HTTP 原文
        </button>
      </div>

      {record.error && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 font-mono text-xs text-red-600 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400">
          {record.error}
        </div>
      )}

      {/* 按模型 token 汇总(llm_usage 台账,准确覆盖池轮换/故障转移) */}
      {(record.taskId || modelsTask) && (
        <div className="rounded-md border border-slate-200 px-3 py-2 dark:border-slate-800">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            任务 #{modelsTask || record.taskId} 按模型 Token 用量
          </div>
          {modelsLoading ? (
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">加载中…</p>
          ) : models.length === 0 ? (
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">暂无台账数据。</p>
          ) : (
            <div className="mt-1.5 space-y-1">
              {models.map((m) => (
                <div key={m.model} className="flex items-center justify-between gap-3 text-xs">
                  <span className="truncate font-mono">{m.model}</span>
                  <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                    {m.calls} 次 · 输入 {formatTokens(m.inputTokens)} · 输出 {formatTokens(m.outputTokens)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {detailLoading ? (
        <p className="py-10 text-center text-sm text-slate-400 dark:text-slate-500">详情加载中…</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <section className="flex min-w-0 flex-col gap-1.5">
            <h3 className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Request{showRaw ? '(原文)' : ''}
            </h3>
            <CodeBlock code={reqText || '(空)'} language={showRaw ? 'text' : 'json'} maxHeight="26rem" />
          </section>
          <section className="flex min-w-0 flex-col gap-1.5">
            <h3 className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Response{showRaw ? '(原文)' : ''}
            </h3>
            <CodeBlock code={respText || '(空)'} language={showRaw ? 'text' : 'json'} maxHeight="26rem" />
          </section>
        </div>
      )}
    </div>
  );
}

function DeleteConfirm({ pickedTask, open, onCancel, onConfirm }: { pickedTask: string; open: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      title="删除任务录制"
      message={`将删除任务 #${pickedTask} 的全部 LLM 录制记录(含请求/响应原文),不可恢复。`}
      danger
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
