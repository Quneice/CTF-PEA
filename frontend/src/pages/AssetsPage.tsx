import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Eye, KeyRound, List, ListTree, Plus, Radar, RefreshCw, Trash2, Upload } from 'lucide-react';
import AssetDetailSections from '@/components/asset/AssetDetailSections';
import AssetFilterBar from '@/components/asset/AssetFilterBar';
import AssetLibraryTree from '@/components/asset/AssetLibraryTree';
import CompanyCard from '@/components/asset/CompanyCard';
import ImportAssetsDrawer from '@/components/asset/ImportAssetsDrawer';
import DslSearch from '@/components/asset/DslSearch';
import ScopeEditDrawer from '@/components/asset/ScopeEditDrawer';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import Tabs from '@/components/common/Tabs';
import IntelligencePanel from '@/components/intelligence/IntelligencePanel';
import { formatDate } from '@/lib/formatters';
import type { Asset, AssetKind, Company } from '@/lib/types';
import { ASSET_KINDS, ASSET_KIND_LABEL, useAssetsStore, type AssetProbeRequest, type ScopeWriteMode } from '@/stores/useAssetsStore';
import { useToastStore } from '@/stores/useToastStore';

// 资产库页。语义对照 up:web/src/app/(main)/function/assets/page.tsx(6997a46,1344 行):
// - 页签:公司 + 六类资产,徽章取 /assets/counts(公司页签为 companies.length)
// - 公司页签:管理卡(头像/资产数/范围徽章)+ 追加/覆盖范围(ScopeEditDrawer,增/改两语义
//   靠 POST /companies/{id}/scope 的 reset 字段区分)+ 删除(可选连带删资产)
// - 资产页签:DSL 搜索条(T10 DslSearch)+ 每类型专属列 + 勾选批量删除 + 分页
// - 行详情 Drawer:资产摘要 + 内嵌 IntelligencePanel(asset 源,跨任务情报汇总)
// 切类型页签重置分页/搜索/选择;瞬时失败保留上一次公司快照;页码越界回夹(store 内处理)。

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200].map((n) => ({ value: String(n), label: `${n} 条/页` }));

/** 每类资产的表格列(对照上游各 TabsContent 的列)。 */
const ASSET_COLS: Record<AssetKind, string[]> = {
  root_domain: ['存活', '域名', 'ICP 备案', '所属公司', '最近活跃', '内网'],
  ip: ['存活', 'IP', 'C 段', '绑定域名', '开放端口', '内网'],
  subdomain: ['存活', '子域名', '根域名', '记录类型', '记录值', '内网'],
  app: ['存活', '应用名', 'Bundle ID', '分类', 'ICP 备案', '内网'],
  service: ['存活', '服务', '域名 / URL', 'IP', '端口', '状态码', '页面标题', '技术栈', '认证', '内网'],
  endpoint: ['存活', '方法', 'URL', '参数', '内网'],
};

const METHOD_COLOR: Record<string, string> = {
  GET: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300',
  POST: 'bg-sky-100 text-sky-700 dark:bg-sky-900/60 dark:text-sky-300',
  PUT: 'bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300',
  PATCH: 'bg-orange-100 text-orange-700 dark:bg-orange-900/60 dark:text-orange-300',
  DELETE: 'bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-300',
  HEAD: 'bg-purple-100 text-purple-700 dark:bg-purple-900/60 dark:text-purple-300',
};

function statusTone(code: number): string {
  if (code >= 500) return 'text-red-600 dark:text-red-400';
  if (code >= 400) return 'text-amber-600 dark:text-amber-400';
  if (code >= 300) return 'text-sky-600 dark:text-sky-400';
  if (code >= 200) return 'text-emerald-600 dark:text-emerald-400';
  return 'text-slate-500 dark:text-slate-400';
}

function MethodBadge({ method }: { method: string }) {
  const m = method.toUpperCase();
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none ${METHOD_COLOR[m] ?? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
      {m || '—'}
    </span>
  );
}

/** 资产行单元格通用样式。 */
function Td({ children, mono, title, wide }: { children: ReactNode; mono?: boolean; title?: string; wide?: boolean }) {
  return (
    <td title={title} className={`px-3 py-2 align-top text-xs text-slate-600 dark:text-slate-300 ${mono ? 'font-mono' : ''} ${wide ? 'max-w-xs truncate' : ''}`}>
      {children}
    </td>
  );
}

/** 存活状态徽标:alive=绿、offline=红、未检测=灰。 */
function AssetStatusBadge({ status }: { status?: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    alive: { label: '存活', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300' },
    offline: { label: '离线', cls: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300' },
    '': { label: '未检测', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' },
  };
  const it = map[status ?? ''] ?? map[''];
  return <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${it.cls}`}>{it.label}</span>;
}

function Chips({ items, mono }: { items: string[]; mono?: boolean }) {
  if (items.length === 0) return <span className="text-slate-400 dark:text-slate-500">—</span>;
  return (
    <div className="flex max-w-xs flex-wrap gap-1">
      {items.map((item, i) => (
        <span key={`${item}-${i}`} className={`rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 dark:border-slate-700 dark:text-slate-300 ${mono ? 'font-mono' : ''}`}>
          {item}
        </span>
      ))}
    </div>
  );
}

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

/** 内网列:安全域与跳板(for asset library visibility). */
function NetworkBadges({ asset }: { asset: Asset }) {
  if (!asset.segmentLabel && !asset.pivotKind) {
    return <span className="text-slate-400 dark:text-slate-500">—</span>;
  }
  return (
    <div className="flex flex-col gap-0.5 text-[10px]">
      {asset.segmentLabel && (
        <span className="truncate rounded bg-sky-100 px-1 py-0.5 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300" title={`安全域 ${asset.segmentLabel}${asset.segmentLayer ? `(${asset.segmentLayer})` : ''}`}>
          {asset.segmentLabel}{asset.segmentLayer ? ` · ${asset.segmentLayer}` : ''}
        </span>
      )}
      {asset.pivotKind && (
        <span className="truncate rounded bg-amber-100 px-1 py-0.5 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300" title={`跳板 #${asset.viaPivotId ?? ''} ${asset.pivotKind}/${asset.pivotStatus ?? ''}`}>
          跳板 {asset.pivotKind}{asset.pivotStatus ? `/${asset.pivotStatus}` : ''}
        </span>
      )}
    </div>
  );
}

/** 各类型行的专属列(对照上游每个 TabsContent 的单元格)。 */
function AssetKindCells({ asset, companyName }: { asset: Asset; companyName: (id?: number) => string }) {
  switch (asset.kind) {
    case 'ip':
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td mono>{asset.ip || '—'}</Td>
          <Td mono>{asset.cSegment || '—'}</Td>
          <Td>
            <Chips mono items={asset.boundDomains ?? []} />
          </Td>
          <Td>
            <Chips mono items={(asset.openPorts ?? []).map((p) => (p.service ? `${p.port}/${p.service}` : String(p.port)))} />
          </Td>
        </>
      );
    case 'subdomain':
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td mono>{asset.domain || '—'}</Td>
          <Td mono>{asset.rootDomain || '—'}</Td>
          <Td>{asset.recordType || '—'}</Td>
          <Td mono wide title={Array.isArray(asset.recordValue) ? asset.recordValue.join(', ') : asset.recordValue}>
            {(Array.isArray(asset.recordValue) ? asset.recordValue.join(', ') : asset.recordValue) || '—'}
          </Td>
        </>
      );
    case 'app':
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td>{asset.appName || '—'}</Td>
          <Td mono>{asset.bundleId || '—'}</Td>
          <Td>{asset.category || '—'}</Td>
          <Td>{asset.appIcp || '—'}</Td>
        </>
      );
    case 'service': {
      const isHttp = asset.serviceType === 'http';
      const svc = asset.serviceName || (isHttp ? 'http' : '') || asset.serviceType || '';
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td>
            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${isHttp ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{svc || '—'}</span>
          </Td>
          <Td mono wide title={asset.domain || asset.url}>
            {asset.domain || asset.url || '—'}
          </Td>
          <Td mono>{asset.ip || '—'}</Td>
          <Td mono>{asset.port != null ? asset.port : '—'}</Td>
          <Td>
            {asset.statusCode != null ? <span className={`font-mono font-semibold tabular-nums ${statusTone(asset.statusCode)}`}>{asset.statusCode}</span> : '—'}
          </Td>
          <Td wide title={asset.pageTitle}>{asset.pageTitle || '—'}</Td>
          <Td>
            <Chips items={asset.technologies ?? []} />
          </Td>
          <Td>
            {(asset.auth ?? []).length === 0 ? (
              <span className="text-slate-400 dark:text-slate-500">—</span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <KeyRound className="h-3 w-3 text-slate-400" />
                {(asset.auth ?? []).length} 组
              </span>
            )}
          </Td>
        </>
      );
    }
    case 'endpoint':
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td>
            <MethodBadge method={asset.method || ''} />
          </Td>
          <Td mono wide title={asset.url}>{asset.url || '—'}</Td>
          <Td>
            <Chips mono items={(asset.params ?? []).map((p) => (typeof p.name === 'string' && p.name ? `${p.name}(${typeof p.location === 'string' ? p.location : '?'})` : '?'))} />
          </Td>
        </>
      );
    default:
      return (
        <>
          <Td><AssetStatusBadge status={asset.assetStatus} /></Td>
          <Td mono>{asset.domain || '—'}</Td>
          <Td>{asset.icp || '—'}</Td>
          <Td>{companyName(asset.companyId) || <span className="text-slate-400 dark:text-slate-500">未归属</span>}</Td>
          <Td>{formatDate(asset.lastSeen)}</Td>
        </>
      );
  }
}

function AssetCells({ asset, companyName }: { asset: Asset; companyName: (id?: number) => string }) {
  return (
    <>
      <AssetKindCells asset={asset} companyName={companyName} />
      <Td><NetworkBadges asset={asset} /></Td>
    </>
  );
}

export default function AssetsPage() {
  const push = useToastStore((s) => s.push);
  const st = useAssetsStore();
  const [tab, setTab] = useState<string>('company');
  const [view, setView] = useState<'tree' | 'list'>('tree');
  const [scopeTarget, setScopeTarget] = useState<{ company: Company | null; mode: ScopeWriteMode } | null>(null);
  const [detail, setDetail] = useState<Asset | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [assetDeleteIds, setAssetDeleteIds] = useState<number[] | null>(null);
  const [companyDeleteTarget, setCompanyDeleteTarget] = useState<Company | null>(null);
  const [deleteCompanyAssets, setDeleteCompanyAssets] = useState(false);
  const [probeConfirm, setProbeConfirm] = useState<(AssetProbeRequest & { label: string }) | null>(null);
  const probeDoneRef = useRef<string | null>(null);
  const probeObservedRunningRef = useRef(false);

  useEffect(() => {
    void useAssetsStore.getState().load();
    void useAssetsStore.getState().refreshProbe();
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
    void useAssetsStore.getState().load();
  }, [st.probeJob?.state, st.probeJob?.id, push]);

  // 资产树与列表共用 type + DSL + 结构化筛选;进入树视图或筛选变化时重拉。
  useEffect(() => {
    if (tab === 'company' || view !== 'tree') return;
    void useAssetsStore.getState().loadTree();
  }, [tab, view, st.kind, st.appliedDsl, st.filters.status, st.filters.importance, st.filters.companyId, st.filters.segmentId, st.filters.pivotId]);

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
  const totalPages = Math.max(1, Math.ceil(st.total / st.pageSize));
  const isCompanyTab = tab === 'company';
  const allPageSelected = st.assets.length > 0 && st.assets.every((a) => st.selected.includes(a.id));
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
    if (st.selected.length > 0) {
      setProbeConfirm({ ids: [...st.selected], label: `已选 ${st.selected.length} 项资产` });
      return;
    }
    if (isCompanyTab) {
      setProbeConfirm({ all: true, label: '全部资产' });
      return;
    }
    setProbeConfirm({
      type: st.kind,
      dsl: st.appliedDsl || undefined,
      label: st.appliedDsl ? `当前搜索命中的${ASSET_KIND_LABEL[st.kind]}资产` : `当前「${ASSET_KIND_LABEL[st.kind]}」页签的全部资产`,
    });
  };

  const confirmProbe = async () => {
    const req = probeConfirm;
    setProbeConfirm(null);
    if (!req) return;
    const body: AssetProbeRequest = { ids: req.ids, type: req.type, dsl: req.dsl, all: req.all };
    const ok = await useAssetsStore.getState().startProbe(body);
    if (!ok) push(useAssetsStore.getState().probeError || '探活启动失败', 'error');
    else push('探活任务已启动，结果会实时写回资产状态', 'info');
  };

  const probeRunning = st.probeJob?.state === 'running';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
              void useAssetsStore.getState().load();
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

      <Tabs tabs={tabs} active={tab} onChange={handleTab} />

      {!isCompanyTab && (
        <AssetFilterBar
          filters={st.filters}
          companies={st.companies}
          segments={st.segments}
          pivots={st.pivots}
          onChange={(patch) => void st.setFilter(patch)}
          onClear={() => void st.clearFilters()}
        />
      )}

      {isCompanyTab ? (
        <section className="flex flex-col gap-3">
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
        <section className="flex min-h-0 flex-col gap-3">
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-slate-300 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setView('tree')}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs ${view === 'tree' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
              >
                <ListTree className="h-3.5 w-3.5" />
                资产树
              </button>
              <button
                type="button"
                onClick={() => setView('list')}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs ${view === 'list' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
              >
                <List className="h-3.5 w-3.5" />
                列表
              </button>
            </div>
            <div className="min-w-0 flex-1">
              <DslSearch value={st.dsl} onChange={st.setDsl} onRun={() => void st.runSearch()} />
            </div>
          </div>
          {st.dslError && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
              {st.dslError}
            </p>
          )}
          {st.error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
              {st.error}
            </p>
          )}
          {view === 'tree' ? (
            <AssetLibraryTree
              nodes={st.treeNodes}
              loading={st.treeLoading}
              error={st.treeError}
              matched={st.treeMatched}
              total={st.treeTotal}
            />
          ) : (
            <>
          {st.loading && st.assets.length === 0 ? (
            <div className="h-64 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
          ) : st.assets.length === 0 ? (
            <EmptyState title={st.appliedDsl ? '没有匹配的资产' : '该类型下还没有资产'} hint={st.appliedDsl ? '调整 DSL 条件或清空搜索再试。' : '任务推进或 ScopeSentry 同步后,资产会按类型出现在这里。'} />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className={`w-full table-fixed border-collapse text-left text-sm ${st.kind === 'service' ? 'min-w-[72rem]' : 'min-w-[46rem]'}`}>
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400">
                    <th className="w-8 px-3 py-2">
                      <input type="checkbox" checked={allPageSelected} onChange={() => st.toggleSelectAll(st.assets.map((a) => a.id))} aria-label="全选本页" />
                    </th>
                    {ASSET_COLS[st.kind].map((col) => (
                      <th key={col} className="px-3 py-2 font-medium">
                        {col}
                      </th>
                    ))}
                    <th className="w-24 px-3 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {st.assets.map((a) => (
                    <tr key={a.id} className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                      <td className="w-8 px-3 py-2 align-top">
                        <input type="checkbox" checked={st.selected.includes(a.id)} onChange={() => st.toggleSelect(a.id)} aria-label={`选择资产 ${assetLabel(a)}`} />
                      </td>
                      <AssetCells asset={a} companyName={companyName} />
                      <td className="w-24 px-3 py-2 text-right align-top">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            aria-label={`查看 ${assetLabel(a)} 详情`}
                            title="详情与资产情报"
                            className="rounded-md border border-slate-300 p-1 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            onClick={() => setDetail(a)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除资产 ${assetLabel(a)}`}
                            title="删除"
                            className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                            onClick={() => setAssetDeleteIds([a.id])}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Select value={String(st.pageSize)} onChange={(v) => void st.setPageSize(Number(v))} options={PAGE_SIZE_OPTIONS} />
            <Pagination page={st.page} totalPages={totalPages} total={st.total} onPage={(p) => void st.setPage(p)} />
          </div>
            </>
          )}
        </section>
      )}

      {/* 行详情抽屉:资产摘要 + 资产情报(asset 源,跨任务汇总) */}
      <Drawer open={detail !== null} onClose={() => setDetail(null)} title={`资产详情 · ${detail ? assetLabel(detail) : ''}`} width="60rem">
        {detail && (
          <div className="space-y-4">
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
            <AssetDetailSections asset={detail} onSaved={() => void useAssetsStore.getState().load()} />
            <IntelligencePanel source={{ type: 'asset', id: detail.id }} />
          </div>
        )}
      </Drawer>

      {/* 资产导入抽屉(引擎查询/文件导入/批次历史) */}
      <ImportAssetsDrawer open={importOpen} onClose={() => setImportOpen(false)} />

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
    </div>
  );
}
