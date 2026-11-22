import { useEffect, useState } from 'react';
import { Anchor, Link2, RefreshCw, Upload } from 'lucide-react';
import type { TaskTabProps } from '@/components/task/tabRegistry';
import DslSearch from '@/components/asset/DslSearch';
import ScopeTextEditor, { type ScopeSaveResult } from '@/components/asset/ScopeTextEditor';
import AssetTable, { assetDisplayName } from '@/components/task/assets/AssetTable';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Tabs from '@/components/common/Tabs';
import type { ScopeRule } from '@/lib/companyScope';
import type { AssetKind } from '@/lib/types';
import { ASSET_KINDS, ASSET_KIND_LABEL, assetSourceLabel, useTaskAssetsStore } from '@/stores/useTaskAssetsStore';
import { useToastStore } from '@/stores/useToastStore';

// 任务 assets tab(测试资产):类型分览 + DSL 搜索 + 绑定/解绑 + scope 批量导入。
// 语义对照 up:web/src/app/(main)/function/tasks/detail/_tabs/assets-tab.tsx(787 行,6997a46):
// - 左类型页签(六类,带计数)/ 右表格;切换类型会清空搜索(各类型 DSL 字段不同)
// - DSL 搜索固定在本任务内(server /assets?task_id&dsl&type;type 不是 DSL 字段)
// - 解绑带确认(DELETE /tasks/{id}/assets/{assetId},server 已核实存在该路由);
//   scope 批量导入:server 的 {scope:[…]} 整批一次是全或无的原子事务,拿不到逐行成败 →
//   ScopeTextEditor + 逐条 {scope:[单条]}(每条原子,400 带「第 1 条范围无效」行号原因),
//   与上游 registerTaskAssetScopes 落库语义一致(域名/IP upsert 全局资产并挂任务)
//   (台账 Ruling-1:组件为本任务产出,T17 复用)
// - 来源标签:asset.taskSource(锚点/Agent/人工…)+ 意图锚点资产清单(intent-assets)

/** scope 批量导入抽屉:ScopeTextEditor + store 逐条 POST。 */
function ScopeImportDrawer({ open, onClose, taskId }: { open: boolean; onClose: () => void; taskId: string }) {
  const importScopeRules = useTaskAssetsStore((s) => s.importScopeRules);
  const push = useToastStore((s) => s.push);

  const onSave = async (rules: ScopeRule[]): Promise<ScopeSaveResult> => {
    const result = await importScopeRules(rules);
    // 全部成功才关抽屉;有失败行留在原地,由编辑器逐行回报
    if (result.failed.length === 0 && result.added > 0) {
      push(`批量导入 ${result.added} 条范围规则`, 'success');
      onClose();
    }
    return result;
  };

  return (
    <Drawer open={open} onClose={onClose} title="批量导入范围规则" width="34rem">
      <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
        将范围规则写入任务「{taskId}」的授权边界(覆盖度分母);每行一条,自动归类,逐条写入并逐行回报成败。
      </p>
      {/* key 随开关变化:每次打开都是空白草稿,关闭时丢弃编辑状态 */}
      <ScopeTextEditor key={String(open)} value="" onSave={onSave} />
    </Drawer>
  );
}

/** 绑定已有资产抽屉:全局资产搜索(不带 task_id)+ 多选 + source_summary 必填的绑定。 */
function AttachDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const taskId = useTaskAssetsStore((s) => s.taskId);
  const candidates = useTaskAssetsStore((s) => s.candidates);
  const candidatesLoading = useTaskAssetsStore((s) => s.candidatesLoading);
  const candidatesError = useTaskAssetsStore((s) => s.candidatesError);
  const searchCandidates = useTaskAssetsStore((s) => s.searchCandidates);
  const attachAssets = useTaskAssetsStore((s) => s.attachAssets);
  const attachBusy = useTaskAssetsStore((s) => s.attachBusy);
  const attachError = useTaskAssetsStore((s) => s.attachError);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const push = useToastStore((s) => s.push);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelected([]);
      void searchCandidates('');
    }
  }, [open, searchCandidates]);

  const toggle = (id: number) => {
    setSelected((current) => (current.includes(id) ? current.filter((v) => v !== id) : [...current, id]));
  };

  const attach = async () => {
    if (selected.length === 0 || !taskId) return;
    const ok = await attachAssets(selected);
    if (ok) {
      push(`已绑定 ${selected.length} 个资产到任务`, 'success');
      setSelected([]);
      onClose();
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title="绑定已有资产" width="34rem">
      <div className="space-y-3">
        <DslSearch
          value={query}
          onChange={setQuery}
          onRun={(v) => void searchCandidates(v)}
          placeholder="搜索全局资产,如 domain=vpn 或 service_name=ssh"
        />
        {candidatesError && <p className="text-xs text-red-500">{candidatesError}</p>}
        {attachError && <p className="text-xs text-red-500">{attachError}</p>}
        <div className="max-h-96 space-y-1 overflow-y-auto">
          {candidatesLoading ? (
            <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">搜索中…</p>
          ) : candidates.length === 0 ? (
            <EmptyState title="没有匹配的全局资产" hint="换个关键词,或先用 scope 导入让探索目标落库。" />
          ) : (
            candidates.map((asset) => {
              const attached = asset.taskIds.includes(Number(taskId));
              const checked = selected.includes(asset.id) || attached;
              return (
                <label
                  key={asset.id}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm ${
                    selected.includes(asset.id)
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60'
                  } ${attached ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-emerald-600"
                    checked={checked}
                    disabled={attached}
                    onChange={() => toggle(asset.id)}
                  />
                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    {ASSET_KIND_LABEL[asset.kind]}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={assetDisplayName(asset)}>
                    {assetDisplayName(asset)}
                  </span>
                  {attached && <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400">已在任务</span>}
                </label>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400">已选 {selected.length} 个(来源标记为「人工加入」)</span>
          <button
            type="button"
            onClick={() => void attach()}
            disabled={attachBusy || selected.length === 0}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {attachBusy ? '绑定中…' : `绑定所选${selected.length > 0 ? ` ${selected.length} 个` : ''}`}
          </button>
        </div>
      </div>
    </Drawer>
  );
}

/** 意图锚点资产抽屉:intent-assets 来源标签清单。 */
function IntentAssetsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const intentAssets = useTaskAssetsStore((s) => s.intentAssets);
  const intentLoading = useTaskAssetsStore((s) => s.intentLoading);
  return (
    <Drawer open={open} onClose={onClose} title="意图锚点资产" width="34rem">
      <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
        被任务意图在黑板中锚定的资产及其关联来源;来源任务继承的锚点仅在终态意图下展示。
      </p>
      {intentLoading ? (
        <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">加载中…</p>
      ) : intentAssets.length === 0 ? (
        <EmptyState icon={Anchor} title="暂无意图锚点资产" hint="意图在黑板中锚定资产后,会出现在这里。" />
      ) : (
        <div className="space-y-1.5">
          {intentAssets.map((item) => (
            <div
              key={`${item.intentId}-${item.assetId}`}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700"
            >
              <div className="flex items-center gap-2">
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {(ASSET_KIND_LABEL[item.kind as AssetKind] ?? item.kind) || '—'}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={item.label}>
                  {item.label || `#${item.assetId}`}
                </span>
                <span className="shrink-0 rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  {assetSourceLabel(item.source)}
                </span>
                {item.inherited && <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">来源任务</span>}
              </div>
              {item.sourceSummary && (
                <p className="mt-1 truncate text-xs text-slate-400 dark:text-slate-500" title={item.sourceSummary}>
                  {item.sourceSummary}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

export default function AssetsTab({ taskId }: TaskTabProps) {
  const open = useTaskAssetsStore((s) => s.open);
  const refresh = useTaskAssetsStore((s) => s.refresh);
  const kind = useTaskAssetsStore((s) => s.kind);
  const counts = useTaskAssetsStore((s) => s.counts);
  const assets = useTaskAssetsStore((s) => s.assets);
  const total = useTaskAssetsStore((s) => s.total);
  const page = useTaskAssetsStore((s) => s.page);
  const pageSize = useTaskAssetsStore((s) => s.pageSize);
  const dsl = useTaskAssetsStore((s) => s.dsl);
  const appliedDsl = useTaskAssetsStore((s) => s.appliedDsl);
  const dslError = useTaskAssetsStore((s) => s.dslError);
  const loading = useTaskAssetsStore((s) => s.loading);
  const error = useTaskAssetsStore((s) => s.error);
  const intentAssets = useTaskAssetsStore((s) => s.intentAssets);
  const detachBusyId = useTaskAssetsStore((s) => s.detachBusyId);
  const detachError = useTaskAssetsStore((s) => s.detachError);
  const setKind = useTaskAssetsStore((s) => s.setKind);
  const setPage = useTaskAssetsStore((s) => s.setPage);
  const setPageSize = useTaskAssetsStore((s) => s.setPageSize);
  const setDsl = useTaskAssetsStore((s) => s.setDsl);
  const runSearch = useTaskAssetsStore((s) => s.runSearch);
  const clearSearch = useTaskAssetsStore((s) => s.clearSearch);
  const detachAsset = useTaskAssetsStore((s) => s.detachAsset);
  const push = useToastStore((s) => s.push);

  const [scopeOpen, setScopeOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [intentOpen, setIntentOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<null | { label: string; id: number }>(null);

  useEffect(() => {
    void open(taskId);
    return () => useTaskAssetsStore.getState().reset();
  }, [taskId, open]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const totalAll = ASSET_KINDS.reduce((sum, k) => sum + (counts[k] ?? 0), 0);

  const confirmRemove = async () => {
    if (!removeTarget) return;
    const ok = await detachAsset(removeTarget.id);
    setRemoveTarget(null);
    if (ok) push(`已解绑 ${removeTarget.label}`, 'success');
  };

  const tabItems = ASSET_KINDS.map((k) => ({ key: k, label: `${ASSET_KIND_LABEL[k]} ${counts[k] ?? 0}` }));
  const searching = appliedDsl !== '';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500 dark:text-slate-400">任务域测试资产:六类分览 + DSL 搜索;共 {totalAll} 个资产</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIntentOpen(true)}
            className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Anchor className="h-4 w-4" />
            意图锚点 {intentAssets.length > 0 ? `(${intentAssets.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setAttachOpen(true)}
            className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Link2 className="h-4 w-4" />
            绑定已有资产
          </button>
          <button
            type="button"
            onClick={() => setScopeOpen(true)}
            className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
          >
            <Upload className="h-4 w-4" />
            批量导入范围
          </button>
          <button
            type="button"
            aria-label="刷新资产"
            onClick={() => void refresh()}
            className="rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <Tabs tabs={tabItems} active={kind} onChange={(key) => void setKind(key as AssetKind)} />

      <DslSearch
        value={dsl}
        onChange={setDsl}
        onRun={(v) => {
          if (v) void runSearch();
          else if (searching) void clearSearch();
        }}
        placeholder={`在本任务的${ASSET_KIND_LABEL[kind]}中搜索,如 ${
          kind === 'service' ? 'service_name=ssh' : kind === 'ip' ? 'ip=10.0' : 'domain=vpn'
        }`}
      />

      {dslError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          DSL 语法有误:{dslError}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      )}
      {detachError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          解绑失败:{detachError}
        </p>
      )}

      <AssetTable
        kind={kind}
        assets={assets}
        loading={loading}
        appliedDsl={searching}
        removing={detachBusyId != null}
        onRemove={(asset) => setRemoveTarget({ label: assetDisplayName(asset), id: asset.id })}
      />

      <Pagination
        page={page}
        totalPages={totalPages}
        total={total}
        onPage={(p) => void setPage(Math.min(Math.max(1, p), totalPages))}
      />
      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        每页
        <select
          className="input w-20 py-1"
          value={pageSize}
          aria-label="每页条数"
          onChange={(e) => void setPageSize(Number(e.target.value))}
        >
          {[25, 50, 100, 200].map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        条
        {searching && <span className="truncate font-mono">DSL:{appliedDsl}</span>}
      </div>

      <ScopeImportDrawer open={scopeOpen} onClose={() => setScopeOpen(false)} taskId={taskId} />
      <AttachDrawer open={attachOpen} onClose={() => setAttachOpen(false)} />
      <IntentAssetsDrawer open={intentOpen} onClose={() => setIntentOpen(false)} />

      <ConfirmDialog
        open={removeTarget != null}
        danger
        title="解绑资产"
        message={removeTarget ? `将 ${removeTarget.label} 从本任务解绑?资产本体保留,只移除任务关联。` : ''}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
