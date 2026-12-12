import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bug, Download, FilterX } from 'lucide-react';
import Tabs from '@/components/common/Tabs';
import Pagination from '@/components/common/Pagination';
import Modal from '@/components/common/Modal';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import StatusBadge from '@/components/common/StatusBadge';
import FindingsFilter from '@/components/finding/FindingsFilter';
import FindingsBatchBar from '@/components/finding/FindingsBatchBar';
import FindingsTable from '@/components/finding/FindingsTable';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import FindingsStatsBar from '@/components/finding/FindingsStatsBar';
import AssetTreeView from '@/components/finding/AssetTreeView';
import FindingCaseList from '@/components/finding/FindingCaseList';
import RetestPanel from '@/components/finding/RetestPanel';
import { useFindingsStore, type FindingRow } from '@/stores/useFindingsStore';
import { FINDING_STATUSES } from '@/stores/findingDto';
import { useRetestsStore } from '@/stores/useRetestsStore';
import { useToastStore } from '@/stores/useToastStore';

// 全局发现页:三视图(列表/资产树/case 分组)+ 统计条 + 复测/深挖/处置/导出。
// 轮询节奏对照上游 findings/page.tsx(6997a46):
// - 当前视图数据 5s(资产树视图只刷右侧列表,左树不轮询)
// - 统计条 5s;进行中复测 3s(复用 T4 useRetestsStore.loadActive)
// 资产树刷新机制核实:上游 asset-tree 组件无 SSE 订阅,也不轮询 —— 进入视图/筛选变化/
// 本页改动发现后重拉,本页如实照做。
const VIEW_REFRESH_MS = 5000;
const STATS_REFRESH_MS = 5000;
const ACTIVE_RETEST_REFRESH_MS = 3000;

const VIEW_TABS = [
  { key: 'list', label: '列表' },
  { key: 'cases', label: 'Case 分组' },
  { key: 'assetTree', label: '资产树' },
];

const STATUS_LABEL: Record<string, string> = Object.fromEntries(FINDING_STATUSES.map((s) => [s.value, s.label]));
const SEVERITY_LABEL: Record<string, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
};

function detailPath(f: FindingRow): string {
  const id = f.findingId || f.id;
  return `/findings/detail?id=${encodeURIComponent(id)}${f.taskId ? `&context_task=${encodeURIComponent(f.taskId)}` : ''}`;
}

export default function FindingsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const push = useToastStore((s) => s.push);
  const {
    items,
    total,
    page,
    pageSize,
    severityFilter,
    statusFilter,
    vulnclassFilter,
    companyFilter,
    companies,
    query,
    dateFrom,
    dateTo,
    assetScope,
    taskIdFilter,
    view,
    loading,
    error,
    groups,
    groupsTotal,
    groupsFindingTotal,
    groupsLoading,
    groupsError,
    assetTree,
    assetTreeTotal,
    assetTreeTruncated,
    assetTreeDroppedKinds,
    assetTreeLoading,
    assetTreeLoaded,
    assetTreeError,
    cases,
    casesTotal,
    casesPage,
    casesLoading,
    casesError,
    stats,
    deepening,
    deepenError,
    patchError,
    exporting,
    exportError,
  } = useFindingsStore();
  const {
    load,
    loadGroups,
    loadAssetTree,
    loadCases,
    loadStats,
    setView,
    setPage,
    setCasesPage,
    setSeverityFilter,
    setStatusFilter,
    setVulnclassFilter,
    setCompanyFilter,
    initFromParams,
    loadCompanies,
    setQuery,
    setDateRange,
    setAssetScope,
    setTaskIdFilter,
    deepen,
    patchFinding,
    fetchFilteredIds,
    batchPatch,
    exportCsv,
  } = useFindingsStore();

  // 进行中复测列表:复用 T4 的 useRetestsStore(勿重建)
  const activeRetests = useRetestsStore((s) => s.active);
  const loadActive = useRetestsStore((s) => s.loadActive);
  const activeRetestIds = useMemo(() => new Set(activeRetests.map((r) => r.findingId)), [activeRetests]);

  const [retestFinding, setRetestFinding] = useState<FindingRow | null>(null);
  const [deepenFinding, setDeepenFinding] = useState<FindingRow | null>(null);
  const [deepenDescription, setDeepenDescription] = useState('');
  // 批量处置:勾选(findingId 字符串)+ 待确认的动作。
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchAsk, setBatchAsk] = useState<{ kind: 'status' | 'severity'; value: string } | null>(null);

  // 当前视图数据刷新(Enter 搜索/查询按钮):只刷当前视图,不连带别人
  // (列表/资产树右侧列表 → load;case 视图 → cases + groups)。
  const refreshView = useCallback(() => {
    const s = useFindingsStore.getState();
    if (s.view === 'cases') {
      if (!s.casesLoading) void s.loadCases();
      if (!s.groupsLoading) void s.loadGroups();
    } else if (!s.loading) {
      void s.load();
    }
  }, []);

  // 行内改动(处置/深挖/复测完成)后的刷新:当前视图 + 统计 + 树(资产树视图)/复测角标。
  const refreshAfterMutation = useCallback(() => {
    void load();
    if (view === 'cases') void loadCases();
    if (view === 'assetTree') void loadAssetTree();
  }, [load, loadAssetTree, loadCases, view]);

  // 首次挂载:先吃 URL 跳转参数(?company= / ?asset_scope=,资产页「查看漏洞」入口),
  // 再按(可能已被参数切换的)视图拉数据;视图切换的加载由 store.setView 负责。
  const firstViewRef = useRef(true);
  useEffect(() => {
    if (!firstViewRef.current) return;
    firstViewRef.current = false;
    const sp = new URLSearchParams(location.search);
    if (sp.get('company') || sp.get('asset_scope')) {
      initFromParams({ company: sp.get('company') ?? undefined, asset_scope: sp.get('asset_scope') ?? undefined });
    }
    const v = useFindingsStore.getState().view;
    if (v === 'cases') {
      void loadCases();
      void loadGroups();
    } else if (v === 'assetTree') {
      void loadAssetTree();
      void load();
    } else {
      void load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  useEffect(() => {
    void loadStats();
    void loadActive();
    void loadCompanies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // loadActive 的 in-flight 标记(上游为 setTimeout 自串行链,此处等价:上一轮未回不发起)
  const retestInFlight = useRef(false);

  // 轮询:当前视图 5s / 统计 5s / 进行中复测 3s(各自带 in-flight 守卫防堆积;
  // 资产树视图只刷右侧列表,左树不轮询)
  useEffect(() => {
    const viewTimer = setInterval(() => {
      const s = useFindingsStore.getState();
      if (s.view === 'cases') {
        if (!s.casesLoading) void s.loadCases();
        if (!s.groupsLoading) void s.loadGroups();
      } else if (!s.loading) {
        void s.load();
      }
    }, VIEW_REFRESH_MS);
    const statsTimer = setInterval(() => {
      if (!useFindingsStore.getState().statsLoading) void loadStats();
    }, STATS_REFRESH_MS);
    const retestTimer = setInterval(() => {
      if (retestInFlight.current) return;
      retestInFlight.current = true;
      void loadActive().finally(() => {
        retestInFlight.current = false;
      });
    }, ACTIVE_RETEST_REFRESH_MS);
    return () => {
      clearInterval(viewTimer);
      clearInterval(statsTimer);
      clearInterval(retestTimer);
    };
  }, [loadStats, loadActive]);

  // 删空最后一页时页码回退(与上游一致)
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const pageFixedRef = useRef(false);
  useEffect(() => {
    if (page > lastPage && !pageFixedRef.current) {
      pageFixedRef.current = true;
      setPage(lastPage);
      void load();
    } else {
      pageFixedRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, lastPage]);

  // 筛选变化:重置游标由 store 完成;此处按当前视图重拉(资产树连带重拉并回到全部资产)
  const applyFilter = (mutate: () => void) => {
    mutate();
    // 换筛选 = 换结果集,旧勾选不能带进批量修改。
    setSelectedFindingIds([]);
    if (view === 'assetTree') setAssetScope('');
    if (view === 'cases') {
      void loadCases();
      void loadGroups();
    } else {
      void load();
      if (view === 'assetTree') void loadAssetTree();
    }
  };

  // 切换资产子树:store 重置游标,列表立刻按 asset_scope 重拉(不等 5s 轮询)
  const handleAssetSelect = (key: string) => {
    setAssetScope(key);
    setSelectedFindingIds([]);
    void load();
  };

  // 行内处置:乐观交给 store 回写,成功后刷统计(计数随状态筛选变化)
  const handleStatus = (f: FindingRow, status: string) => {
    if (status === f.status) return;
    void patchFinding(f.findingId || f.id, { status }).then((updated) => {
      if (updated) {
        push(`已标记为「${STATUS_LABEL[status] ?? status}」`, 'success');
        void loadStats();
        refreshAfterMutation();
      }
    });
  };
  const handleSeverity = (f: FindingRow, severity: string) => {
    if (severity === f.severity) return;
    void patchFinding(f.findingId || f.id, { severity }).then((updated) => {
      if (updated) {
        push('严重度已更新', 'success');
        void loadStats();
        refreshAfterMutation();
      }
    });
  };

  const selectedIdSet = useMemo(() => new Set(selectedFindingIds), [selectedFindingIds]);
  const toggleFinding = (id: string) =>
    setSelectedFindingIds((prev) =>
      prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id],
    );
  const togglePageFindings = (ids: string[]) =>
    setSelectedFindingIds((prev) => {
      const all = ids.length > 0 && ids.every((id) => prev.includes(id));
      if (all) return prev.filter((id) => !ids.includes(id));
      const merged = new Set(prev);
      for (const id of ids) merged.add(id);
      return [...merged];
    });

  const selectAllFilteredFindings = async () => {
    const ids = await fetchFilteredIds();
    if (ids === null) {
      push(useFindingsStore.getState().patchError || '加载筛选结果失败', 'error');
      return;
    }
    setSelectedFindingIds(ids.map(String));
    push(`已选中当前筛选命中的 ${ids.length} 个漏洞`, 'info');
  };

  const confirmBatch = async () => {
    const ask = batchAsk;
    setBatchAsk(null);
    if (!ask) return;
    const ids = selectedFindingIds
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0);
    if (ids.length === 0) {
      push('请先选择要修改的漏洞', 'info');
      return;
    }
    setBatchBusy(true);
    const updated = await batchPatch({
      ids,
      ...(ask.kind === 'status' ? { status: ask.value } : { severity: ask.value }),
    });
    setBatchBusy(false);
    if (updated === null) {
      push(useFindingsStore.getState().patchError || '批量修改失败', 'error');
      return;
    }
    setSelectedFindingIds([]);
    push(`已批量更新 ${updated} 个漏洞`, 'success');
    void loadStats();
    refreshAfterMutation();
  };

  const submitDeepen = async () => {
    if (!deepenFinding) return;
    const ok = await deepen(deepenFinding.findingId || deepenFinding.id, deepenDescription);
    if (!ok) return;
    push('深挖意图已提交,原任务将追加人工 Worker 意图', 'success');
    setDeepenFinding(null);
    setDeepenDescription('');
    void loadActive();
    refreshAfterMutation();
  };

  const doExport = async () => {
    const ok = await exportCsv();
    if (ok) push('CSV 已导出', 'success');
  };

  const tableActions = {
    onRowClick: (f: FindingRow) => navigate(detailPath(f)),
    onStatusChange: handleStatus,
    onSeverityChange: handleSeverity,
    onRetest: (f: FindingRow) => setRetestFinding(f),
    onDeepen: (f: FindingRow) => {
      setDeepenFinding(f);
      setDeepenDescription('');
    },
    onChat: (f: FindingRow) => {
      const id = f.findingId || f.id;
      navigate(`/chat?finding=${encodeURIComponent(id)}&agent=pentest`);
    },
    activeRetestIds,
  };

  const selectedTreeNode = assetScope ? assetTree.find((n) => n.key === assetScope) : null;
  const batchValueLabel = batchAsk
    ? batchAsk.kind === 'status'
      ? STATUS_LABEL[batchAsk.value] ?? batchAsk.value
      : SEVERITY_LABEL[batchAsk.value] ?? batchAsk.value
    : '';
  const listBody = (
    <>
      <FindingsTable
        items={items}
        actions={tableActions}
        selection={{
          selectedIds: selectedIdSet,
          onToggle: toggleFinding,
          onToggleAll: togglePageFindings,
        }}
      />
      <Pagination page={page} totalPages={Math.max(1, Math.ceil(total / pageSize))} total={total} onPage={(p) => {
        setPage(p);
        void load();
      }} />
    </>
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 overflow-hidden p-2">
      <div className="flex shrink-0 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-3">
        <div className="flex items-center gap-2">
          {activeRetests.length > 0 && (
            <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-600 dark:text-emerald-400">
              {activeRetests.length} 个复测进行中
            </span>
          )}
          <button
            type="button"
            onClick={() => void doExport()}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Download className="h-4 w-4" />
            {exporting ? '导出中…' : '导出 CSV'}
          </button>
        </div>
      </div>

      <FindingsStatsBar stats={stats} />

      <FindingsFilter
        severity={severityFilter}
        status={statusFilter}
        vulnclass={vulnclassFilter}
        vulnclasses={stats?.vulnclasses ?? []}
        company={companyFilter}
        companies={companies}
        query={query}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onSeverity={(v) => applyFilter(() => setSeverityFilter(v))}
        onStatus={(v) => applyFilter(() => setStatusFilter(v))}
        onVulnclass={(v) => applyFilter(() => setVulnclassFilter(v))}
        onCompany={(v) => applyFilter(() => setCompanyFilter(v))}
        onQuery={setQuery}
        onDateRange={(from, to) => applyFilter(() => setDateRange(from, to))}
        onSearch={() => refreshView()}
      />

      {view !== 'cases' && total > 0 && (
        <FindingsBatchBar
          selectedCount={selectedFindingIds.length}
          total={total}
          busy={batchBusy}
          onSelectAllFiltered={() => void selectAllFilteredFindings()}
          onClear={() => setSelectedFindingIds([])}
          onBatchStatus={(status) => setBatchAsk({ kind: 'status', value: status })}
          onBatchSeverity={(severity) => setBatchAsk({ kind: 'severity', value: severity })}
        />
      )}

      {(exportError || patchError || deepenError) && (
        <p className="text-sm text-red-500">{exportError ?? patchError ?? deepenError}</p>
      )}
      {taskIdFilter && (
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-emerald-600 dark:text-emerald-400">
            仅看任务 #{taskIdFilter}
          </span>
          <button
            type="button"
            onClick={() => applyFilter(() => setTaskIdFilter(''))}
            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <FilterX className="h-3.5 w-3.5" />
            清除任务过滤
          </button>
        </div>
      )}

      <Tabs
        tabs={VIEW_TABS}
        active={view}
        onChange={(key) => {
          if (key === view) return;
          void setView(key as typeof view);
        }}
      />

      {(error || groupsError || assetTreeError) && (
        <p className="text-sm text-red-500">{error ?? groupsError ?? assetTreeError}</p>
      )}
      </div>

      {/* 视图内容独立滚动:列表/分组/资产树不会互相覆盖或撑出页面 */}
      <div className="min-h-0 flex-1 overflow-auto pr-1">
      {/* 列表视图 */}
      {view === 'list' &&
        (loading && items.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={Bug}
            title="还没有漏洞发现"
            hint="任务运行产出漏洞后会出现在这里;可用上方筛选或日期范围缩小范围。"
          />
        ) : (
          listBody
        ))}

      {/* case 分组视图:任务分组导航 + case 折叠夹列表 */}
      {view === 'cases' && (
        <FindingCaseList
          rows={cases}
          loading={casesLoading}
          error={casesError}
          page={casesPage}
          pageSize={20}
          total={casesTotal}
          onPage={(p) => {
            setCasesPage(p);
            void loadCases();
          }}
          onRetry={() => {
            void loadCases();
            void loadGroups();
          }}
          onOpenFinding={(f) => navigate(detailPath(f))}
          header={
            <div className="flex flex-col gap-2">
              {groups.length > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {groupsFindingTotal} 个漏洞分布在 {groupsTotal} 个任务组:
                </p>
              )}
              {groupsLoading && groups.length === 0 && (
                <p className="py-2 text-center text-xs text-slate-500 dark:text-slate-400">任务分组加载中…</p>
              )}
              {!groupsLoading && groups.length === 0 && !groupsError && (
                <p className="text-xs text-slate-500 dark:text-slate-400">当前筛选下没有任务分组。</p>
              )}
              {groups.map((g) => (
                <div
                  key={g.taskId || '__unassigned__'}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="truncate text-sm font-medium">
                      {g.taskId ? `${g.taskName || `任务 #${g.taskId}`}` : '未分组 / 任务已删'}
                    </p>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400" title={g.taskDescription}>
                      {g.taskDescription || '无描述'}
                    </p>
                  </div>
                  {g.taskStatus && <StatusBadge status={g.taskStatus} />}
                  <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {g.count} 个发现(严重 {g.critical} / 高危 {g.high} / 中危 {g.medium} / 低危 {g.low})
                  </span>
                  <div className="flex items-center gap-2">
                    {g.taskId && (
                      <button
                        type="button"
                        onClick={() => {
                          applyFilter(() => setTaskIdFilter(g.taskId));
                          void setView('list');
                        }}
                        className="rounded-md border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        看列表
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {groupsTotal > groups.length && groups.length > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  仅显示前 {groups.length} 个任务组(共 {groupsTotal} 组),缩小筛选可查看其余分组。
                </p>
              )}
            </div>
          }
        />
      )}

      {/* 资产树视图:左树导航 + 右侧该子树下的发现 */}
      {view === 'assetTree' && (
        <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            {assetTreeLoading && !assetTreeLoaded ? (
              <div className="flex min-h-36 items-center justify-center text-sm text-slate-500">加载中…</div>
            ) : (
              <AssetTreeView
                nodes={assetTree}
                selected={assetScope}
                onSelect={handleAssetSelect}
                loading={assetTreeLoading}
                truncated={assetTreeTruncated}
                droppedKinds={assetTreeDroppedKinds}
                findingTotal={assetTreeTotal}
                onRefresh={() => void loadAssetTree()}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
              <button
                type="button"
                className={`rounded px-1.5 py-0.5 ${assetScope === '' ? 'bg-emerald-500/10 font-medium text-emerald-600 dark:text-emerald-400' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                onClick={() => handleAssetSelect('')}
              >
                全部资产
              </button>
              {selectedTreeNode && (
                <>
                  <span>›</span>
                  <button
                    type="button"
                    title={selectedTreeNode.label}
                    className="max-w-64 truncate rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-600 dark:text-emerald-400"
                    onClick={() => handleAssetSelect(selectedTreeNode.key)}
                  >
                    {selectedTreeNode.label}
                  </button>
                </>
              )}
              <span className="ml-auto text-xs tabular-nums">
                共 {total} 个发现
              </span>
            </div>
            {loading && items.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
            ) : items.length === 0 ? (
              <EmptyState icon={Bug} title="该子树下暂无发现" hint="换一个资产节点或放宽筛选试试。" />
            ) : (
              listBody
            )}
          </div>
        </div>
      )}
      </div>

      {/* 复测抽屉:复用 T4 RetestsPanel(历史 + 发起复测) */}
      <Drawer
        open={retestFinding !== null}
        onClose={() => setRetestFinding(null)}
        title={`漏洞复测 #${retestFinding?.findingId || retestFinding?.id || ''}`}
        width="28rem"
      >
        {retestFinding && (
          <RetestPanel
            findingId={retestFinding.findingId || retestFinding.id}
            findingName={retestFinding.name}
            onCompleted={() => {
              void loadStats();
              void loadActive();
              refreshAfterMutation();
            }}
          />
        )}
      </Drawer>

      {/* 深挖对话框:向原任务追加人工 Worker 意图 */}
      <Modal
        open={deepenFinding !== null}
        onClose={() => {
          if (deepening) return;
          setDeepenFinding(null);
          setDeepenDescription('');
        }}
        title="深挖此漏洞"
        width="36rem"
      >
        <div className="space-y-3">
          <p className="break-words text-sm font-medium">
            {deepenFinding?.taskId ? `任务 #${deepenFinding.taskId} · ` : ''}
            {deepenFinding?.name}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            描述你希望深入利用的方向(上限 4000 字)。提交后会在原任务下创建高优先级人工意图,任务恢复执行并交由 Worker 处理。
          </p>
          <textarea
            className="input min-h-28"
            value={deepenDescription}
            maxLength={4000}
            rows={5}
            disabled={deepening}
            onChange={(e) => setDeepenDescription(e.target.value)}
            placeholder="例如:尝试横向越权读取相邻租户数据,并给出可复现的请求序列。"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
              disabled={deepening}
              onClick={() => {
                setDeepenFinding(null);
                setDeepenDescription('');
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={deepening || !deepenDescription.trim()}
              onClick={() => void submitDeepen()}
            >
              {deepening ? '提交中…' : '提交深挖'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={batchAsk !== null}
        title="批量修改漏洞"
        message={`将把已选的 ${selectedFindingIds.length} 个漏洞的${
          batchAsk?.kind === 'severity' ? '严重度' : '状态'
        }改为「${batchValueLabel}」。修改会立即写回数据库并刷新当前列表。`}
        onConfirm={() => void confirmBatch()}
        onCancel={() => setBatchAsk(null)}
      />
    </div>
  );
}
