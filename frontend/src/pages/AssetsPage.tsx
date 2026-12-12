import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bug, Plus, Radar, RefreshCw, Trash2, Upload } from 'lucide-react';
import Asset360Drawer from '@/components/asset/Asset360Drawer';
import AssetDetailSections from '@/components/asset/AssetDetailSections';
import AssetFilterBar from '@/components/asset/AssetFilterBar';
import AssetLibraryTree from '@/components/asset/AssetLibraryTree';
import PrivilegeFootholdPanel from '@/components/asset/PrivilegeFootholdPanel';
import CompanyCard from '@/components/asset/CompanyCard';
import ImportAssetsDrawer from '@/components/asset/ImportAssetsDrawer';
import DslSearch from '@/components/asset/DslSearch';
import ScopeEditDrawer from '@/components/asset/ScopeEditDrawer';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import Tabs from '@/components/common/Tabs';
import IntelligencePanel from '@/components/intelligence/IntelligencePanel';
import { formatDate } from '@/lib/formatters';
import { buildProbeScope, type ProbeScope } from '@/lib/assetProbeScope';
import type { Asset, AssetKind, Company } from '@/lib/types';
import { ASSET_KINDS, ASSET_KIND_LABEL, useAssetsStore, type ScopeWriteMode } from '@/stores/useAssetsStore';
import { useAsset360Store } from '@/stores/useAsset360Store';
import { useAssetCategoriesStore } from '@/stores/useAssetCategoriesStore';
import { useToastStore } from '@/stores/useToastStore';

// 资产库页。语义对照 up:web/src/app/(main)/function/assets/page.tsx(6997a46,1344 行):
// - 页签:公司 + 六类资产,徽章取 /assets/counts(公司页签为 companies.length)
// - 公司页签:管理卡(头像/资产数/范围徽章)+ 追加/覆盖范围(ScopeEditDrawer,增/改两语义
//   靠 POST /companies/{id}/scope 的 reset 字段区分)+ 删除(可选连带删资产)
// - 资产页签:DSL 搜索条(T10 DslSearch)+ 每类型专属列 + 勾选批量删除 + 分页
// - 行详情 Drawer:资产摘要 + 内嵌 IntelligencePanel(asset 源,跨任务情报汇总)
// 切类型页签重置分页/搜索/选择;瞬时失败保留上一次公司快照;页码越界回夹(store 内处理)。

/** 行主标题(详情抽屉/aria 用):各类型取最能标识它的一项。 */
export function assetLabel(a: Asset): string {
  switch (a.kind) {
    case 'ip':
      return a.ip || `#${a.id}`;
    case 'app':
      return a.appName || a.bundleId || `#${a.id}`;
    case 'service':
      return a.url || a.domain || a.ip || `#${a.id}`;
    case 'endpoint':
      return a.url || `#${a.id}`;
    default:
      return a.domain || `#${a.id}`;
  }
}
export default function AssetsPage() {
  const push = useToastStore((s) => s.push);
  const navigate = useNavigate();
  const st = useAssetsStore();
  const categories = useAssetCategoriesStore((s) => s.catalog);
  const asset360 = useAsset360Store((s) => s.data);
  const asset360AssetId = useAsset360Store((s) => s.assetId);
  const [tab, setTab] = useState<string>('company');
  const [scopeTarget, setScopeTarget] = useState<{ company: Company | null; mode: ScopeWriteMode } | null>(null);
  const [detail, setDetail] = useState<Asset | null>(null);
  const [asset360Id, setAsset360Id] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [assetDeleteIds, setAssetDeleteIds] = useState<number[] | null>(null);
  const [companyDeleteTarget, setCompanyDeleteTarget] = useState<Company | null>(null);
  const [deleteCompanyAssets, setDeleteCompanyAssets] = useState(false);
  const [probeConfirm, setProbeConfirm] = useState<ProbeScope | null>(null);
  // 树内搜索是纯前端标签过滤,提升到页面才能让探活只覆盖当前可见目标。
  const [treeKeyword, setTreeKeyword] = useState('');
  const probeDoneRef = useRef<string | null>(null);
  const probeObservedRunningRef = useRef(false);

  useEffect(() => {
    void useAssetsStore.getState().load();
    void useAssetsStore.getState().refreshProbe();
    void useAssetCategoriesStore.getState().loadCatalog();
  }, []);

  // 探活进行中:每秒拉一次进度;完成后刷新列表/计数,并提示一次。
  useEffect(() => {
    if (st.probeJob?.state !== 'running') return;
    probeObservedRunningRef.current = true;
    const t = window.setInterval(() => void useAssetsStore.getState().refreshProbe(), 1000);
    return () => window.clearInterval(t);
  }, [st.probeJob?.state]);

  useEffect(() => {
    const job = st.probeJob;
    if (!job || job.state !== 'done' || probeDoneRef.current === job.id) return;
    if (!probeObservedRunningRef.current) return; // 打开页面时看到的是历史任务,不重复提示
    probeDoneRef.current = job.id;
    probeObservedRunningRef.current = false;
    push(`探活完成：存活 ${job.alive}，离线 ${job.offline}`, job.offline > 0 ? 'info' : 'success');
    void useAssetsStore.getState().refreshAssets();
  }, [st.probeJob?.state, st.probeJob?.id, push]);

  // 资产树与列表共用 type + DSL + 结构化筛选;进入树视图或筛选变化时重拉。
  useEffect(() => {
    if (tab === 'company') return;
    void useAssetsStore.getState().loadTree();
  }, [tab, st.kind, st.appliedDsl, st.filters]);

  const companyName = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of st.companies) m.set(c.id, c.name);
    return (id?: number) => (id ? (m.get(id) ?? '') : '');
  }, [st.companies]);

  const detailProbe = useMemo(() => {
    const p = detail?.extra?.probe;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const o = p as Record<string, unknown>;
    return {
      status: String(o.status ?? ''),
      method: String(o.method ?? ''),
      target: String(o.target ?? ''),
      error: String(o.error ?? ''),
      at: String(o.at ?? ''),
    };
  }, [detail]);

  const totalAssets = useMemo(() => Object.values(st.counts).reduce((a, b) => a + b, 0), [st.counts]);
  const isCompanyTab = tab === 'company';
  const tabs = [
    { key: 'company', label: `公司 ${st.companies.length}` },
    ...ASSET_KINDS.map((k) => ({ key: k, label: `${ASSET_KIND_LABEL[k]} ${st.counts[k] ?? 0}` })),
  ];

  const handleTab = (key: string) => {
    setTab(key);
    if (key !== 'company' && key !== st.kind) void st.setKind(key as AssetKind);
  };

  const confirmDeleteAssets = async () => {
    if (!assetDeleteIds) return;
    const ids = assetDeleteIds;
    setAssetDeleteIds(null);
    const deleted = await useAssetsStore.getState().deleteAssets(ids);
    if (deleted === null) push(useAssetsStore.getState().deleteError || '删除资产失败', 'error');
    else push(`已删除 ${deleted} 项资产`, 'success');
  };

  const confirmDeleteCompany = async () => {
    if (!companyDeleteTarget) return;
    const target = companyDeleteTarget;
    const withAssets = deleteCompanyAssets;
    setCompanyDeleteTarget(null);
    setDeleteCompanyAssets(false);
    const assetsDeleted = await useAssetsStore.getState().deleteCompany(target.id, withAssets);
    if (assetsDeleted === null) push(useAssetsStore.getState().companyDeleteError || '删除公司失败', 'error');
    else if (assetsDeleted > 0) push(`公司已删除,连带删除资产 ${assetsDeleted} 项`, 'success');
    else push('公司已删除', 'success');
  };

  const requestProbe = () => {
    const scope = buildProbeScope({
      selected: st.selected,
      isCompanyTab,
      kind: st.kind,
      appliedDsl: st.appliedDsl,
      filters: st.filters,
      matched: st.treeMatched,
      treeKeyword,
      treeNodes: st.treeNodes,
    });
    if (!scope) {
      push('当前树内搜索没有命中可探活的资产', 'info');
      return;
    }
    setProbeConfirm(scope);
  };

  const confirmProbe = async () => {
    const scope = probeConfirm;
    setProbeConfirm(null);
    if (!scope) return;
    const ok = await useAssetsStore.getState().startProbe(scope.request);
    if (!ok) push(useAssetsStore.getState().probeError || '探活启动失败', 'error');
    else push('探活任务已启动，结果会实时写回资产状态', 'info');
  };

  const probeRunning = st.probeJob?.state === 'running';

  const openDetail = async (id: number) => {
    const asset = await useAssetsStore.getState().fetchAsset(id);
    if (asset) {
      setDetail(asset);
      // 详情抽屉直接展示权限/据点与利用方式,不用再进 360 才能看到。
      void useAsset360Store.getState().load(id);
    } else {
      push('资产详情加载失败', 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          共 <span className="tabular-nums">{totalAssets}</span> 项资产 · {st.companies.length} 家公司
        </p>
        <div className="flex items-center gap-2">
          {!isCompanyTab && st.selected.length > 0 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500"
              onClick={() => setAssetDeleteIds([...st.selected])}
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除选中 ({st.selected.length})
            </button>
          )}
          <button
            type="button"
            disabled={probeRunning || st.probeStarting}
            className="inline-flex items-center gap-1 rounded-md border border-violet-300 px-3 py-1.5 text-sm text-violet-700 hover:bg-violet-50 disabled:opacity-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/40"
            onClick={requestProbe}
          >
            <Radar className={`h-4 w-4 ${probeRunning ? 'animate-pulse' : ''}`} />
            {probeRunning
              ? `探活中 ${st.probeJob?.done ?? 0}/${st.probeJob?.total ?? 0}`
              : st.selected.length > 0
                ? `探活选中 (${st.selected.length})`
                : '资产探活'}
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            onClick={() => {
              st.clearSelection();
              void useAssetsStore.getState().refreshAssets();
            }}
          >
            <RefreshCw className={`h-4 w-4 ${st.loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 text-sm text-white hover:bg-sky-500"
            onClick={() => setImportOpen(true)}
          >
            <Upload className="h-4 w-4" />
            导入资产
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            onClick={() => setScopeTarget({ company: null, mode: 'append' })}
          >
            <Plus className="h-4 w-4" />
            新建公司
          </button>
        </div>
      </div>

      {(st.probeJob || st.probeError) && (
        <div className="shrink-0 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-xs text-violet-800 dark:border-violet-900/60 dark:bg-violet-950/20 dark:text-violet-200">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {st.probeJob
                ? st.probeJob.state === 'running'
                  ? `资产探活中：${st.probeJob.done}/${st.probeJob.total}`
                  : st.probeJob.state === 'error'
                    ? '资产探活失败'
                    : `探活完成：存活 ${st.probeJob.alive}，离线 ${st.probeJob.offline}`
                : '探活失败'}
            </span>
            <button type="button" className="text-violet-500 hover:text-violet-700 dark:text-violet-400" onClick={() => st.clearProbe()}>
              关闭
            </button>
          </div>
          {st.probeError && <p className="mt-1 text-red-600 dark:text-red-400">{st.probeError}</p>}
          {st.probeJob && (
            <>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-violet-200/70 dark:bg-violet-900/50">
                <div
                  className={`h-full rounded-full ${st.probeJob.state === 'error' ? 'bg-red-500' : 'bg-violet-500'}`}
                  style={{ width: `${st.probeJob.total > 0 ? Math.min(100, Math.round((st.probeJob.done / st.probeJob.total) * 100)) : 100}%` }}
                />
              </div>
              <p className="mt-1 text-[11px] text-violet-600/80 dark:text-violet-300/80">
                {st.probeJob.state === 'running' ? '探测中…' : `存活 ${st.probeJob.alive} · 离线 ${st.probeJob.offline}`}
                {st.probeJob.errors > 0 ? ` · 写入失败 ${st.probeJob.errors}` : ''}
                {st.probeJob.lastError ? ` · ${st.probeJob.lastError}` : ''}
              </p>
            </>
          )}
        </div>
      )}

      <div className="shrink-0">
        <Tabs tabs={tabs} active={tab} onChange={handleTab} />
      </div>

      {!isCompanyTab && (
        <AssetFilterBar
          filters={st.filters}
          companies={st.companies}
          segments={st.segments}
          pivots={st.pivots}
          categories={categories}
          onChange={(patch) => void st.setFilter(patch)}
          onClear={() => void st.clearFilters()}
        />
      )}

      {isCompanyTab ? (
        <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          {st.companiesError && (
            <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-400">
              公司列表加载失败:{st.companiesError}(已保留上次结果,可重试)
            </p>
          )}
          {st.companiesLoading && st.companies.length === 0 ? (
            <div className="h-48 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
          ) : st.companies.length === 0 ? (
            <EmptyState
              title="还没有公司"
              hint="新建公司并配置范围规则(域名 / IP / 网段 / ICP / 关键词),探索会按范围自动归属资产。"
              action={
                <button
                  type="button"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
                  onClick={() => setScopeTarget({ company: null, mode: 'append' })}
                >
                  新建公司
                </button>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {st.companies.map((c) => (
                <CompanyCard key={c.id} company={c} onEditScope={(company, mode) => setScopeTarget({ company, mode })} onDelete={setCompanyDeleteTarget} />
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="shrink-0">
            <DslSearch value={st.dsl} onChange={st.setDsl} onRun={() => void st.runSearch()} />
          </div>
          {st.dslError && (
            <p role="alert" className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
              {st.dslError}
            </p>
          )}
          {st.error && (
            <p role="alert" className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
              {st.error}
            </p>
          )}
          <AssetLibraryTree
            nodes={st.treeNodes}
            loading={st.treeLoading}
            error={st.treeError}
            matched={st.treeMatched}
            total={st.treeTotal}
            selectedIds={st.selected}
            onToggleSelect={st.toggleSelect}
            onToggleSelectAll={st.toggleSelectAll}
            onOpenDetail={(id) => void openDetail(id)}
            keyword={treeKeyword}
            onKeywordChange={setTreeKeyword}
          />
        </section>
      )}

      {/* 行详情抽屉:资产摘要 + 资产情报(asset 源,跨任务汇总) */}
      <Drawer open={detail !== null} onClose={() => setDetail(null)} title={`资产详情 · ${detail ? assetLabel(detail) : ''}`} width="60rem">
        {detail && (
          <div className="space-y-4">
            <div className="flex flex-wrap justify-end gap-2">
              {/* 资产 → 漏洞联动:跳到漏洞发现页按该资产(含子树)过滤 */}
              <button
                type="button"
                onClick={() => navigate(`/findings?asset_scope=a:${detail.id}`)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Bug className="h-3.5 w-3.5" />
                查看该资产的漏洞
              </button>
              <button
                type="button"
                onClick={() => setAsset360Id(detail.id)}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
              >
                查看 360 运营视图
              </button>
            </div>
            {asset360AssetId === detail.id && asset360 && (asset360.privileges.length > 0 || asset360.footholds.length > 0) ? (
              <section className="rounded-lg border border-amber-200 bg-amber-50/40 p-3 dark:border-amber-900/60 dark:bg-amber-950/20">
                <PrivilegeFootholdPanel privileges={asset360.privileges} footholds={asset360.footholds} />
              </section>
            ) : null}
            <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
              <dt className="text-slate-400 dark:text-slate-500">类型</dt>
              <dd className="text-slate-600 dark:text-slate-300">{ASSET_KIND_LABEL[detail.kind]}</dd>
              <dt className="text-slate-400 dark:text-slate-500">主要标识</dt>
              <dd className="break-all font-mono text-slate-600 dark:text-slate-300">{assetLabel(detail)}</dd>
              {detail.kind === 'root_domain' || detail.kind === 'subdomain' ? (
                <>
                  <dt className="text-slate-400 dark:text-slate-500">根域名</dt>
                  <dd className="break-all font-mono text-slate-600 dark:text-slate-300">{detail.rootDomain || detail.domain || '—'}</dd>
                </>
              ) : null}
              <dt className="text-slate-400 dark:text-slate-500">所属公司</dt>
              <dd className="text-slate-600 dark:text-slate-300">{companyName(detail.companyId) || '未归属'}</dd>
              <dt className="text-slate-400 dark:text-slate-500">关联任务</dt>
              <dd className="text-slate-600 dark:text-slate-300">{detail.taskIds.length > 0 ? detail.taskIds.map((id) => `#${id}`).join(' ') : '—'}</dd>
              <dt className="text-slate-400 dark:text-slate-500">最近活跃</dt>
              <dd className="text-slate-600 dark:text-slate-300">{formatDate(detail.lastSeen)}</dd>
              {detailProbe && (
                <>
                  <dt className="text-slate-400 dark:text-slate-500">最近探活</dt>
                  <dd className="break-all text-slate-600 dark:text-slate-300" title={detailProbe.error || detailProbe.target}>
                    {detailProbe.status === 'alive' ? '存活' : detailProbe.status === 'offline' ? '离线' : '未知'}
                    {detailProbe.method ? ` · ${detailProbe.method}` : ''}
                    {detailProbe.at ? ` · ${formatDate(detailProbe.at)}` : ''}
                    {detailProbe.error ? ` · ${detailProbe.error}` : ''}
                  </dd>
                </>
              )}
              {detail.segmentLabel && (
                <>
                  <dt className="text-slate-400 dark:text-slate-500">安全域</dt>
                  <dd className="text-slate-600 dark:text-slate-300">
                    {detail.segmentLabel}{detail.segmentLayer ? ` · ${detail.segmentLayer}` : ''}
                  </dd>
                </>
              )}
              {detail.pivotKind && (
                <>
                  <dt className="text-slate-400 dark:text-slate-500">跳板</dt>
                  <dd className="text-slate-600 dark:text-slate-300">
                    #{detail.viaPivotId ?? '—'} · {detail.pivotKind}{detail.pivotStatus ? `/${detail.pivotStatus}` : ''}
                  </dd>
                </>
              )}
            </dl>
            {/* 资产增强区块:结构化字段 / 人工标注(保存后重拉)/ 来源批次 */}
            <AssetDetailSections asset={detail} onSaved={() => void useAssetsStore.getState().refreshAssets()} />
            <IntelligencePanel source={{ type: 'asset', id: detail.id }} />
          </div>
        )}
      </Drawer>

      {/* 资产导入抽屉(引擎查询/文件导入/批次历史) */}
      <ImportAssetsDrawer
        open={importOpen}
        onClose={() => {
          setImportOpen(false);
          // 导入/回滚会增删资产,关闭抽屉时把树与计数一并刷新。
          void useAssetsStore.getState().refreshAssets();
        }}
      />

      {/* 公司范围编辑抽屉(新建 / 追加 / 覆盖) */}
      <ScopeEditDrawer open={scopeTarget !== null} company={scopeTarget?.company ?? null} mode={scopeTarget?.mode ?? 'append'} onClose={() => setScopeTarget(null)} />

      {/* 资产删除确认(单行勾选共用) */}
      <ConfirmDialog
        open={assetDeleteIds !== null}
        title="删除资产"
        danger
        message={`将从资产库中删除 ${assetDeleteIds?.length ?? 0} 项资产,删除后相关任务不再归属这些资产。此操作不可恢复。`}
        onConfirm={() => void confirmDeleteAssets()}
        onCancel={() => setAssetDeleteIds(null)}
      />

      <ConfirmDialog
        open={probeConfirm !== null}
        title="资产探活"
        message={`将对${probeConfirm?.label ?? ''}发起 HTTP/TCP/DNS 存活探测，并更新资产的存活状态与最近活跃时间。探测会产生真实网络请求，请确认目标在授权范围内。`}
        onConfirm={() => void confirmProbe()}
        onCancel={() => setProbeConfirm(null)}
      />

      {/* 公司删除确认:可选连带删除名下资产(server delete_assets) */}
      <Modal open={companyDeleteTarget !== null} onClose={() => setCompanyDeleteTarget(null)} title={`删除公司 · ${companyDeleteTarget?.name ?? ''}`} width="26rem">
        <div className="space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-300">删除后该公司的范围规则将一并移除;未勾选连带删除时,名下资产仅解除归属、保留在资产库中。</p>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-slate-200 p-3 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60">
            <input type="checkbox" className="mt-0.5" checked={deleteCompanyAssets} onChange={(e) => setDeleteCompanyAssets(e.target.checked)} />
            <span className="text-sm text-slate-600 dark:text-slate-300">
              同时删除公司名下的资产
              <span className="block text-xs text-slate-400 dark:text-slate-500">勾选后,归属该公司的资产将从资产库中删除,不可恢复。</span>
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              onClick={() => setCompanyDeleteTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={st.companyDeleting}
              className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void confirmDeleteCompany()}
            >
              {st.companyDeleting ? '删除中…' : '删除'}
            </button>
          </div>
        </div>
      </Modal>

      <Asset360Drawer
        assetId={asset360Id}
        open={asset360Id !== null}
        onClose={() => {
          setAsset360Id(null);
          // 360 面板里可改状态/分类/跨域方案,关闭时同步刷新表格。
          void useAssetsStore.getState().refreshAssets();
        }}
      />
    </div>
  );
}
