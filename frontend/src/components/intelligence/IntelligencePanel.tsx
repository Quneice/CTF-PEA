// components/intelligence/IntelligencePanel.tsx — 任务/资产情报面板(参数化端点)。
// 语义对照 up:web/src/components/intelligence-panel.tsx(6997a46,497 行),不抄实现:
// - 三分类 tab(凭据/线索/敏感数据,kind 值以 server 为准)+ 计数
// - kind/status/q 筛选 + 分页(server limit/offset,默认 25/页)
// - 详情抽屉(IntelDetailDrawer):PATCH status、凭据重试、关联流量查看(IntelTrafficDialog)
// - 端点参数化:{type:'task'} → /api/tasks/{id}/intelligence*,{type:'asset'} → /api/assets/{id}/intelligence*
//   (Task 17 资产库复用本组件;资产域 server 未注册 PATCH/retry,store 层直接拒绝)
import { useEffect, useState } from "react";
import { KeyRound, Lightbulb, RefreshCw, ShieldAlert } from "lucide-react";
import { useIntelligenceStore, type IntelligenceSource } from "../../stores/useIntelligenceStore";
import type { IntelligenceItem, IntelligenceKind } from "../../lib/types";
import DebouncedSearch from "../common/DebouncedSearch";
import EmptyState from "../common/EmptyState";
import Pagination from "../common/Pagination";
import ResizableTable from "../common/ResizableTable";
import Select from "../common/Select";
import Tabs from "../common/Tabs";
import IntelDetailDrawer from "./IntelDetailDrawer";
import IntelTrafficDialog from "./IntelTrafficDialog";
import { INTEL_KINDS, INTEL_STATUS_LABELS, confidenceLabel, kindBadgeClass, kindLabel, statusBadgeClass, statusLabel } from "./labels";

const POLL_MS = 8000;

interface IntelligencePanelProps {
  source: IntelligenceSource;
}

/** 证据/内容压缩预览(按 Unicode 码点截断,与上游 intelligencePreview 语义一致)。 */
function preview(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : text;
}

const KIND_ICONS: Record<string, typeof KeyRound> = {
  credential: KeyRound,
  lead: Lightbulb,
  sensitive_data: ShieldAlert,
};

export default function IntelligencePanel({ source }: IntelligencePanelProps) {
  const store = useIntelligenceStore();
  const {
    items,
    total,
    counts,
    enabled,
    credentialAgentEnabled,
    kindFilter,
    statusFilter,
    query,
    page,
    pageSize,
    loading,
    error,
    detail,
    detailError,
  } = store;
  const [searchDraft, setSearchDraft] = useState("");
  const [selected, setSelected] = useState<IntelligenceItem | null>(null);
  const [trafficTarget, setTrafficTarget] = useState<{ intelId: number; trafficId: string } | null>(null);

  // 源切换 → store 重置筛选并加载;本地选择/搜索草稿同步清掉。
  // 依赖用原始值(source 每次渲染都是新对象,依赖对象本身会每帧重拉)
  useEffect(() => {
    void useIntelligenceStore.getState().setSource(source);
    setSearchDraft("");
    setSelected(null);
    setTrafficTarget(null);
  }, [source.type, source.id]);

  // 轻轮询:任务进行中新情报持续出现(与上游 8s 一致);标签页隐藏时跳过
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void useIntelligenceStore.getState().load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  // 列表刷新后,同步选中行到最新数据(详情抽屉展示新状态)
  useEffect(() => {
    if (!selected) return;
    const fresh = items.find((i) => i.id === selected.id);
    if (fresh && fresh !== selected) setSelected(fresh);
  }, [items, selected]);

  const openDetail = (item: IntelligenceItem) => {
    setSelected(item);
    void store.loadDetail(item.id);
  };
  const closeDetail = () => {
    setSelected(null);
    store.clearDetail();
  };

  const totalAll = Object.values(counts).reduce((a, b) => a + b, 0);
  const tabItems = [
    { key: "", label: `全部 ${totalAll}` },
    ...INTEL_KINDS.map((k) => ({ key: k.value, label: `${k.label} ${counts[k.value] ?? 0}` })),
  ];
  const statusOptions = [
    { value: "", label: "全部状态" },
    ...Object.entries(kindFilter ? (INTEL_STATUS_LABELS[kindFilter as IntelligenceKind] ?? {}) : {}).map(([value, label]) => ({
      value,
      label,
    })),
  ];
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  // 详情抽屉优先展示 loadDetail 的完整数据(含 inherited 精确回填)
  const drawerItem = detail && selected && detail.id === selected.id ? detail : selected;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {source.type === "task"
          ? "探索过程沉淀的凭据、线索与敏感数据;继承任务(关联任务)的情报也会出现在这里。"
          : "该资产在各次测试中沉淀的凭据、线索与敏感数据(跨任务汇总)。"}
      </p>

      {/* 任务情报开关未开启提示(资产域无该开关) */}
      {source.type === "task" && !enabled && !loading && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
          任务情报未开启:在「系统设置 → 任务情报」打开后,探索过程才会沉淀情报。
        </p>
      )}

      <Tabs tabs={tabItems} active={kindFilter} onChange={(k) => void store.setKindFilter(k)} />

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-56 flex-1">
          <DebouncedSearch
            value={searchDraft}
            onChange={setSearchDraft}
            onSearch={(v) => void store.setQuery(v.trim())}
            placeholder="搜索标题 / 内容 / 证据"
          />
        </div>
        {kindFilter && <Select value={statusFilter} onChange={(v) => void store.setStatusFilter(v)} options={statusOptions} />}
        <button
          type="button"
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => void store.load()}
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      )}
      {detailError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          详情加载失败:{detailError}
        </p>
      )}

      {loading && items.length === 0 ? (
        <div className="h-48 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title={query || kindFilter || statusFilter ? "没有匹配的情报" : "还没有情报"}
          hint={
            query || kindFilter || statusFilter
              ? "调整筛选条件或搜索词再试。"
              : enabled
                ? source.type === "task"
                  ? "任务推进后,探索过程会自动沉淀凭据、线索与敏感数据。"
                  : "资产参与测试后,情报会跨任务汇总到这里。"
                : source.type === "task"
                  ? "开启任务情报开关后,探索过程才会开始沉淀情报。"
                  : "任务侧开启任务情报后,资产维度才会有情报沉淀。"
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <ResizableTable
            tableId="intelligence"
            className="w-full min-w-[64rem] border-collapse text-left text-sm"
            initialWidths={[0.2, 1 / 3, 0.1, 0.12, 0.1, 0.13, 0.08]}
          >
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400">
                <th className="px-3 py-2 font-medium">情报</th>
                <th className="px-3 py-2 font-medium">证据 / 凭据</th>
                <th className="px-3 py-2 font-medium">状态</th>
                <th className="px-3 py-2 font-medium">来源</th>
                <th className="px-3 py-2 font-medium">资产</th>
                <th className="px-3 py-2 font-medium">时间</th>
                <th className="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const Icon = KIND_ICONS[item.kind] ?? KeyRound;
                const creds = item.kind === "credential" ? item.credentials : undefined;
                const accounts = creds?.accounts ?? [];
                return (
                  <tr key={item.id} className="border-b border-slate-100 align-top last:border-b-0 dark:border-slate-800">
                    <td className="px-3 py-2">
                      <div className="flex flex-col items-start gap-1">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${kindBadgeClass(item.kind)}`}>
                          <Icon className="h-3 w-3" />
                          {kindLabel(item.kind)}
                        </span>
                        <span className="break-words font-medium text-slate-700 dark:text-slate-200">{item.title}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-col gap-1">
                        {creds && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {accounts.length > 0 ? `${accounts.length} 组账号` : "解析中…"}
                            {(creds.traffic ?? []).length > 0 && ` · ${(creds.traffic ?? []).length} 条关联流量`}
                          </span>
                        )}
                        <p className="break-all text-xs text-slate-500 dark:text-slate-400">{preview(item.evidence, 120)}</p>
                        {Array.from(item.evidence).length > 120 && (
                          <button type="button" className="text-left text-xs text-emerald-600 underline underline-offset-2 dark:text-emerald-400" onClick={() => openDetail(item)}>
                            展开全文
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-col items-start gap-1">
                        <span className={`rounded-full px-2 py-0.5 text-xs ${statusBadgeClass(item.kind, item.status)}`}>
                          {statusLabel(item.kind, item.status)}
                        </span>
                        <span className="text-xs text-slate-400 dark:text-slate-500">{confidenceLabel(item.confidence)}</span>
                      </div>
                    </td>
                    <td className="break-all px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                      <div className="flex flex-col gap-1">
                        <span>
                          任务 #{item.taskId} · {item.worker || "Agent"}
                        </span>
                        {item.inherited && <span className="text-slate-400 dark:text-slate-500">继承</span>}
                      </div>
                    </td>
                    <td className="break-all px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                      {item.assetIds.length > 0 ? item.assetIds.map((id) => `#${id}`).join(" ") : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                      {item.createdAt.replace("T", " ").slice(0, 19)}
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        onClick={() => openDetail(item)}
                      >
                        详情
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </ResizableTable>
        </div>
      )}

      <Pagination page={page} totalPages={totalPages} total={total} onPage={(p) => void store.setPage(p)} />

      <IntelDetailDrawer item={drawerItem} source={source} agentEnabled={credentialAgentEnabled} onTraffic={(trafficId) => drawerItem && setTrafficTarget({ intelId: drawerItem.id, trafficId })} onClose={closeDetail} />
      <IntelTrafficDialog intelId={trafficTarget?.intelId ?? 0} trafficId={trafficTarget?.trafficId ?? null} onClose={() => setTrafficTarget(null)} />
    </div>
  );
}
