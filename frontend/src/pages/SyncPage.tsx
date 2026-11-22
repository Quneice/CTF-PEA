import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Loader2,
  PlugZap,
  RefreshCw,
} from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Tabs from '@/components/common/Tabs';
import type { SSProject, SSTask, SyncResult, SyncStatus } from '@/lib/types';
import {
  SYNC_ASSET_TYPES,
  useSyncStore,
  type SyncAssetType,
  type SyncDimension,
} from '@/stores/useSyncStore';
import { useToastStore } from '@/stores/useToastStore';

// 资产同步页(ScopeSentry 数据源)。对照 up:web/src/app/(main)/function/sync/page.tsx(6997a46,525 行):
// - 数据源卡:地址 + API Key 保存(POST datasource;不存在时先建占位行),状态徽章 + 轻量连通探测
// - 工作台(已配置且启用才出现):项目/任务两维度(勾选目标)+ 资产类型勾选(子域名/服务/Web 应用)
//   + 项目维度可连带建公司(含根域范围)→ 同步结果(syned 分类型计数/公司/警告/错误前 20 条)
// - 服务端分页(每页 50,行数不足即末页);搜索即拉取
// 桌面版:文案中文硬编码;结果面板合并进本页(无独立组件)。

const DIMENSION_TABS = [
  { key: 'project', label: '按项目' },
  { key: 'task', label: '按任务' },
];

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  loading: { label: '检测中', cls: 'bg-slate-500/10 text-slate-600 dark:text-slate-300' },
  missing: { label: '未创建', cls: 'bg-red-500/10 text-red-600 dark:text-red-400' },
  unconfigured: { label: '未配置', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  disabled: { label: '已配置未启用', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  reachable: { label: '已连接', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  unreachable: { label: '不可达', cls: 'bg-red-500/10 text-red-600 dark:text-red-400' },
};

function statusKey(status: SyncStatus | null, loading: boolean): string {
  if (loading || !status) return 'loading';
  if (!status.exists) return 'missing';
  if (!status.configured) return 'unconfigured';
  if (!status.enabled) return 'disabled';
  return status.reachable ? 'reachable' : 'unreachable';
}

function StatusPill({ status, loading }: { status: SyncStatus | null; loading: boolean }) {
  const { label, cls } = STATUS_BADGE[statusKey(status, loading)];
  return <span className={`rounded-full px-2 py-0.5 text-xs ${cls}`}>{label}</span>;
}

export default function SyncPage() {
  const push = useToastStore((s) => s.push);
  const {
    status,
    statusLoading,
    statusError,
    error,
    loadStatus,
    saveDatasource,
  } = useSyncStore();

  useEffect(() => {
    void loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ready = !!status && status.exists && status.configured && status.enabled;

  const handleSaveDatasource = (url: string, apiKey: string) => {
    return saveDatasource(url, apiKey).then((ok) => {
      const err = useSyncStore.getState().error;
      if (ok) push(status?.exists ? '数据源已保存' : '数据源已创建', 'success');
      else push(err || '保存失败', 'error');
      return ok;
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">资产同步</h1>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
          从 ScopeSentry 按项目或任务拉取子域名、服务、Web 应用资产,映射进本机资产库。
        </p>
      </div>

      <DataSourceCard
        status={status}
        loading={statusLoading}
        error={statusError}
        hasRow={!!status?.exists}
        savedUrl={status?.url ?? ''}
        tools={status?.tools ?? []}
        onRefresh={() => void loadStatus()}
        onSave={handleSaveDatasource}
      />

      {ready ? (
        <SyncWorkbench />
      ) : (
        <EmptyState
          icon={CloudDownload}
          title="数据源就绪后开始同步"
          hint={
            statusError
              ? `状态获取失败:${statusError}`
              : '先在上方完成 ScopeSentry 地址与 API Key 配置并确认可达。'
          }
        />
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

/** 数据源配置卡:未建行时先创建占位,再填地址/API Key 保存并启用。 */
function DataSourceCard({
  status,
  loading,
  error,
  hasRow,
  savedUrl,
  tools,
  onRefresh,
  onSave,
}: {
  status: SyncStatus | null;
  loading: boolean;
  error: string | null;
  hasRow: boolean;
  savedUrl: string;
  tools: string[];
  onRefresh: () => void;
  onSave: (url: string, apiKey: string) => Promise<boolean>;
}) {
  const [url, setUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);

  // 状态里带回已保存的地址 → 回填(仅空表单时,避免覆盖正在编辑的内容)
  useEffect(() => {
    if (savedUrl && !url) setUrl(savedUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedUrl]);

  const save = () => {
    if (busy) return;
    setBusy(true);
    void onSave(url, apiKey).then((ok) => {
      if (ok) setApiKey(''); // 保存成功才清空 API Key 输入
      setBusy(false);
    });
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <PlugZap className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">数据源</h2>
          <StatusPill status={status} loading={loading} />
          {status?.reachable === false && status.configured && status.enabled && (
            <span className="text-xs text-slate-500 dark:text-slate-400">检查地址与 API Key,或数据源服务是否在线。</span>
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {!hasRow ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            尚未创建 ScopeSentry 数据源。创建后再填入地址与 API Key。
          </p>
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            创建数据源
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {!status?.configured && (
            <p className="text-sm text-amber-600 dark:text-amber-400">数据源还没有配置地址或 API Key。</p>
          )}
          {status?.configured && !status.enabled && (
            <p className="text-sm text-amber-600 dark:text-amber-400">信息不完整,数据源未启用;补全后保存即可启用。</p>
          )}
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">服务地址(MCP HTTP)</span>
              <input
                className="input"
                placeholder="https://scope-sentry.example.com/mcp/"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">API Key(X-API-Key)</span>
              <input
                className="input"
                type="password"
                placeholder="ssk_..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={busy}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              保存并启用
            </button>
            {status?.enabled && tools.length > 0 && (
              <span className="text-xs text-slate-500 dark:text-slate-400">已发现 {tools.length} 个 MCP 工具</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** 同步工作台:维度页签 + 目标勾选列表 + 资产类型/选项 + 同步与结果。 */
function SyncWorkbench() {
  const push = useToastStore((s) => s.push);
  const {
    dimension,
    projects,
    tasks,
    listLoading,
    listError,
    search,
    page,
    hasNext,
    selected,
    assetTypes,
    createCompany,
    syncing,
    result,
    setDimension,
    loadList,
    setQuery,
    setSearch,
    setPage,
    toggleSelect,
    toggleSelectAll,
    toggleAssetType,
    setCreateCompany,
    runSync,
  } = useSyncStore();

  // 数据源就绪后拉一次列表(此后维度/搜索/翻页各 action 自行拉取)
  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = dimension === 'project' ? projects : tasks;
  const allSelected = rows.length > 0 && rows.length === selected.length;

  const handleSync = () => {
    void runSync().then((ok) => {
      if (ok) {
        const r = useSyncStore.getState().result;
        const total = Object.values(r?.synced ?? {}).reduce((a, b) => a + b, 0);
        push(`同步完成,共入库 ${total} 条`, 'success');
      } else {
        push(useSyncStore.getState().error || '同步失败', 'error');
      }
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">同步目标</h2>
        <Tabs tabs={DIMENSION_TABS} active={dimension} onChange={(k) => setDimension(k as SyncDimension)} />
      </div>

      {/* 资产类型 + 项目维度连带建公司 */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span className="text-slate-600 dark:text-slate-300">资产类型</span>
        {SYNC_ASSET_TYPES.map((t) => (
          <label key={t.key} className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={assetTypes[t.key]}
              onChange={(e) => toggleAssetType(t.key as SyncAssetType, e.target.checked)}
            />
            {t.label}
          </label>
        ))}
        {dimension === 'project' && (
          <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={createCompany} onChange={(e) => setCreateCompany(e.target.checked)} />
            连带创建公司(含根域范围)
          </label>
        )}
      </div>

      {/* 搜索 + 同步操作条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[220px] max-w-sm flex-1">
          <DebouncedSearch
            value={search}
            onChange={setQuery}
            onSearch={(v) => void setSearch(v)}
            placeholder={dimension === 'project' ? '搜索项目名称' : '搜索任务名称'}
          />
        </div>
        <button
          type="button"
          onClick={() => void loadList()}
          disabled={listLoading}
          className="flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-4 w-4 ${listLoading ? 'animate-spin' : ''}`} />
        </button>
        <div className="flex-1" />
        <span className="text-xs text-slate-500 dark:text-slate-400">已选 {selected.length} 项</span>
        <button
          type="button"
          onClick={handleSync}
          disabled={syncing || selected.length === 0}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudDownload className="h-4 w-4" />}
          开始同步
        </button>
      </div>

      {listError && <p className="text-sm text-red-600 dark:text-red-400">{listError}</p>}

      {/* 目标列表 */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="w-10 px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) => toggleSelectAll(e.target.checked)}
                  aria-label="全选"
                />
              </th>
              <th className="px-4 py-2.5 font-medium">{dimension === 'project' ? '项目' : '任务'}</th>
              {dimension === 'project' ? (
                <>
                  <th className="px-4 py-2.5 font-medium">标签</th>
                  <th className="px-4 py-2.5 text-right font-medium">资产数</th>
                </>
              ) : (
                <>
                  <th className="px-4 py-2.5 font-medium">进度</th>
                  <th className="px-4 py-2.5 font-medium">结束 / 创建时间</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {dimension === 'project'
              ? projects.map((p) => (
                  <ProjectRow key={p.id} project={p} selected={selected.includes(p.id)} onToggle={() => toggleSelect(p.id)} />
                ))
              : tasks.map((t) => (
                  <TaskRow key={t.id || t.name} task={t} selected={selected.includes(t.name)} onToggle={() => toggleSelect(t.name)} />
                ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400 dark:text-slate-500">
                  {listLoading ? '加载中…' : `没有${search ? '匹配的' : ''}${dimension === 'project' ? '项目' : '任务'}`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 服务端分页:行数满页才可能还有下一页(上游同款) */}
      <div className="flex items-center justify-end gap-2 text-sm text-slate-500 dark:text-slate-400">
        <span>第 {page} 页</span>
        <button
          type="button"
          aria-label="上一页"
          disabled={page <= 1 || listLoading}
          onClick={() => void setPage(page - 1)}
          className="rounded-md border border-slate-300 p-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="下一页"
          disabled={!hasNext || listLoading}
          onClick={() => void setPage(page + 1)}
          className="rounded-md border border-slate-300 p-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {result && <SyncResultPanel result={result} />}
    </section>
  );
}

function ProjectRow({ project, selected, onToggle }: { project: SSProject; selected: boolean; onToggle: () => void }) {
  return (
    <tr
      className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40"
      onClick={onToggle}
    >
      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`选择 ${project.name}`} />
      </td>
      <td className="px-4 py-2.5 font-medium text-slate-700 dark:text-slate-200">{project.name || '—'}</td>
      <td className="px-4 py-2.5">
        {project.tag ? (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {project.tag}
          </span>
        ) : (
          '—'
        )}
      </td>
      <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500 dark:text-slate-400">
        {project.assetCount ?? 0}
      </td>
    </tr>
  );
}

function TaskRow({ task, selected, onToggle }: { task: SSTask; selected: boolean; onToggle: () => void }) {
  return (
    <tr
      className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40"
      onClick={onToggle}
    >
      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`选择 ${task.name}`} />
      </td>
      <td className="px-4 py-2.5 font-medium text-slate-700 dark:text-slate-200">{task.name || '—'}</td>
      <td className="px-4 py-2.5">
        <span
          className={`rounded px-1.5 py-0.5 text-xs ${
            task.progress === 100
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
          }`}
        >
          {task.progress != null ? `${task.progress}%` : '—'}
        </span>
      </td>
      <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">
        {task.endTime || task.creatTime || '—'}
      </td>
    </tr>
  );
}

/** 同步结果:分类型计数徽章 + 建的公司 + 警告全量 + 错误前 20 条。 */
function SyncResultPanel({ result }: { result: SyncResult }) {
  const typeLabels: Record<string, string> = { subdomain: '子域名', service: '服务', app: 'Web 应用', ip: 'IP' };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-800 dark:bg-slate-800/40">
      <div className="flex flex-wrap gap-2">
        {Object.entries(result.synced ?? {}).map(([k, v]) => (
          <span key={k} className="rounded bg-slate-200/70 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
            {typeLabels[k] ?? k}:{v}
          </span>
        ))}
        {(result.companies ?? []).length > 0 && (
          <span className="text-xs text-slate-500 dark:text-slate-400">
            已创建公司:{(result.companies ?? []).join('、')}
          </span>
        )}
      </div>
      {(result.warnings ?? []).length > 0 && (
        <ul className="list-inside list-disc text-xs text-amber-600 dark:text-amber-400">
          {(result.warnings ?? []).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {(result.errors ?? []).length > 0 && (
        <ul className="list-inside list-disc text-xs text-red-600 dark:text-red-400">
          {(result.errors ?? []).slice(0, 20).map((e) => (
            <li key={e}>{e}</li>
          ))}
          {(result.errors ?? []).length > 20 && (
            <li>…… 其余 {(result.errors ?? []).length - 20} 条已省略</li>
          )}
        </ul>
      )}
      {(result.warnings ?? []).length === 0 && (result.errors ?? []).length === 0 && (
        <p className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="h-3.5 w-3.5" />
          全部目标同步完成,可在资产库查看。
        </p>
      )}
      {Object.values(result.synced ?? {}).every((v) => v === 0) && (
        <p className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
          <AlertCircle className="h-3.5 w-3.5" />
          本次未入库任何资产(目标下可能没有命中所选类型的资产)。
        </p>
      )}
      <p className="text-[11px] text-slate-400 dark:text-slate-500">
        单目标单类型入库上限 5000 条,超限自动截断并在上方给出警告。
      </p>
    </div>
  );
}
