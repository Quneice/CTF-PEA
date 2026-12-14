// components/traffic/TrafficHistory.tsx — 全局流量历史列表(T8 之后的第 6 个 traffic 组件)。
// 语义对照 up:web/src/components/traffic-history.tsx(6997a46),列表/筛选/懒加载/删除逻辑
// 由 useTrafficStore 承载:
// - GET /api/traffic?…(筛选/排序/分页;自动刷新 5s 仅第 1 页,翻页回看历史不被拉走)
// - GET /api/traffic/hosts?task_id=  → host 过滤下拉
// - 行选中懒加载 GET /api/traffic/exchange?id= → Drawer 详情(req/resp 原文 CodeBlock)
// - 行操作「发送到 Repeater」:seedFromEvidence(上游 requestFromTraffic 语义)→ 跳 /repeater
// - 删除:host 子串删除(全局页)/清空全部(全局页);任务域(详情 traffic tab)隐藏删除入口
// 列:时间/method/host/url/status/类型/长度;可排序 ts/status/resp_len(server sortColumns 白名单)。
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight, Loader2, RadioTower, RefreshCw, Send, Trash2 } from "lucide-react";
import { ApiError, api } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/formatters";
import type { TrafficDetail, TrafficExchange } from "../../lib/types";
import { useRepeaterStore } from "../../stores/useRepeaterStore";
import { useTrafficStore, TRAFFIC_AUTO_REFRESH_MS, type TrafficSortField } from "../../stores/useTrafficStore";
import { useToastStore } from "../../stores/useToastStore";
import CodeBlock from "../common/CodeBlock";
import ConfirmDialog from "../common/ConfirmDialog";
import DebouncedSearch from "../common/DebouncedSearch";
import Drawer from "../common/Drawer";
import Pagination from "../common/Pagination";
import ResizableTable from "../common/ResizableTable";
import Select from "../common/Select";
import TrafficStats from "./TrafficStats";

const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
const PAGE_SIZES = [25, 50, 100, 200];
const STATUS_BUCKETS = ["2xx", "3xx", "4xx", "5xx"];

/** 状态码配色(上游 statusTone:5xx 红/4xx amber/3xx 蓝/2xx emerald)。 */
function statusTone(status: number): string {
  if (status >= 500) return "text-red-600 dark:text-red-400";
  if (status >= 400) return "text-amber-600 dark:text-amber-400";
  if (status >= 300) return "text-sky-600 dark:text-sky-400";
  if (status >= 200) return "text-emerald-600 dark:text-emerald-400";
  return "text-slate-500 dark:text-slate-400";
}

/** 可排序表头:点击排序(同列翻转方向),带方向指示。 */
function SortHead({ field, label, className = "" }: { field: TrafficSortField; label: string; className?: string }) {
  const sort = useTrafficStore((s) => s.sort);
  const setSort = useTrafficStore((s) => s.setSort);
  const active = sort.field === field;
  return (
    <th
      className={`px-3 py-1 ${className}`}
      aria-sort={active ? (sort.order === "desc" ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        onClick={() => setSort(field)}
        title={active ? `点击改为${sort.order === "desc" ? "升序" : "降序"}` : `按${label}降序排列`}
        className={`inline-flex items-center gap-1 hover:text-slate-700 dark:hover:text-slate-200 ${
          active ? "text-slate-700 dark:text-slate-200" : ""
        }`}
      >
        {label}
        <span aria-hidden="true">{active ? (sort.order === "desc" ? "↓" : "↑") : "↕"}</span>
      </button>
    </th>
  );
}

/**
 * 文本筛选输入:本地值 + 300ms 防抖提交(上游对各筛选框的防抖语义,避免每键一把请求);
 * store 侧筛选被重置(切作用域)时回同步输入框。
 */
function useDebouncedCommit(storeValue: string, commit: (v: string) => void) {
  const [value, setValue] = useState(storeValue);
  const timer = useRef<number | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    setValue(storeValue);
  }, [storeValue]);
  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    },
    [],
  );
  const onChange = (v: string) => {
    setValue(v);
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commitRef.current(v), 300);
  };
  return { value, onChange };
}

/** 详情抽屉:行选中懒加载的原始 req/resp(CodeBlock http 分段)。 */
function ExchangeDetail({
  onSendToRepeater,
  sending,
}: {
  onSendToRepeater: (e: TrafficExchange) => void;
  sending: string | null;
}) {
  const detailId = useTrafficStore((s) => s.detailId);
  const detail = useTrafficStore((s) => s.detail);
  const detailLoading = useTrafficStore((s) => s.detailLoading);
  const detailError = useTrafficStore((s) => s.detailError);
  const exchanges = useTrafficStore((s) => s.exchanges);
  const selectExchange = useTrafficStore((s) => s.selectExchange);
  const clearDetail = useTrafficStore((s) => s.clearDetail);
  const selected = exchanges.find((e) => e.id === detailId) ?? null;

  if (detailId == null) return null;
  return (
    <Drawer open onClose={clearDetail} title="流量详情" width="60rem">
      {selected && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className={`font-mono font-semibold ${statusTone(selected.status)}`}>{selected.status}</span>
            <span className="font-mono">{selected.method}</span>
            <span className="break-all font-mono text-slate-700 dark:text-slate-200">{selected.url}</span>
            <span>{formatDate(selected.ts)}</span>
            <button
              type="button"
              disabled={sending != null}
              onClick={() => onSendToRepeater(selected)}
              className="ml-auto inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {sending === selected.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              发送到 Repeater
            </button>
          </div>
          {detailError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="rounded-md border border-red-200 bg-red-50 px-3 py-1 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
                {detailError}
              </p>
              <button
                type="button"
                onClick={() => void selectExchange(selected.id)}
                className="text-xs text-emerald-700 hover:underline dark:text-emerald-400"
              >
                重试加载
              </button>
            </div>
          ) : detailLoading ? (
            <div className="flex h-64 items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载原始报文…
            </div>
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
              <div className="min-w-0">
                <p className="mb-1 text-xs font-medium text-slate-500 dark:text-slate-400">请求 Request</p>
                <CodeBlock code={detail?.req ?? ""} language="http" maxHeight="30rem" />
              </div>
              <div className="min-w-0">
                <p className="mb-1 text-xs font-medium text-slate-500 dark:text-slate-400">响应 Response</p>
                <CodeBlock code={detail?.resp ?? ""} language="http" maxHeight="30rem" />
              </div>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

export default function TrafficHistory({ taskId }: { taskId?: string }) {
  const taskIdScope = taskId ?? null;
  const navigate = useNavigate();
  const push = useToastStore((s) => s.push);

  const exchanges = useTrafficStore((s) => s.exchanges);
  const enabled = useTrafficStore((s) => s.enabled);
  const proxy = useTrafficStore((s) => s.proxy);
  const count = useTrafficStore((s) => s.count);
  const total = useTrafficStore((s) => s.total);
  const page = useTrafficStore((s) => s.page);
  const size = useTrafficStore((s) => s.size);
  const filters = useTrafficStore((s) => s.filters);
  const hosts = useTrafficStore((s) => s.hosts);
  const loading = useTrafficStore((s) => s.loading);
  const error = useTrafficStore((s) => s.error);
  const deleting = useTrafficStore((s) => s.deleting);
  const applyScope = useTrafficStore((s) => s.applyScope);
  const setFilter = useTrafficStore((s) => s.setFilter);
  const setPage = useTrafficStore((s) => s.setPage);
  const setSize = useTrafficStore((s) => s.setSize);
  const selectExchange = useTrafficStore((s) => s.selectExchange);
  const startAutoRefresh = useTrafficStore((s) => s.startAutoRefresh);
  const stopAutoRefresh = useTrafficStore((s) => s.stopAutoRefresh);
  const deleteHost = useTrafficStore((s) => s.deleteHost);
  const deleteAll = useTrafficStore((s) => s.deleteAll);

  // 全局页的删除确认:null = 关闭;"filter" = 按 host 子串删除,"all" = 清空
  const [deleteMode, setDeleteMode] = useState<"filter" | "all" | null>(null);
  // 正在发送到 Repeater 的 exchange id(防重复点击)
  const [sending, setSending] = useState<string | null>(null);
  // 高级筛选行收起态:默认收起,给列表让行数
  const [advOpen, setAdvOpen] = useState(false);
  // 「列表 / 统计」视图:统计视图复用同一套筛选与任务域
  const [view, setView] = useState<"list" | "stats">("list");

  // 文本筛选的本地输入态:关键词走 DebouncedSearch 自带防抖,其余 300ms 防抖提交
  const [qInput, setQInput] = useState(filters.q);
  useEffect(() => {
    setQInput(filters.q);
  }, [filters.q]);
  const bodyInput = useDebouncedCommit(filters.body, (v) => setFilter({ body: v }));
  const pathInput = useDebouncedCommit(filters.path, (v) => setFilter({ path: v }));
  const respMinInput = useDebouncedCommit(filters.respMin, (v) => setFilter({ respMin: v }));
  const respMaxInput = useDebouncedCommit(filters.respMax, (v) => setFilter({ respMax: v }));

  // 任务域切换(全局页 ↔ 详情 tab):重置筛选并重新拉取;卸载停掉自动刷新
  useEffect(() => {
    void applyScope(taskIdScope);
    return () => stopAutoRefresh();
  }, [taskIdScope, applyScope, stopAutoRefresh]);

  // 列表视图才跑 5s 自动刷新;统计视图有自己的手动刷新,避免后台空拉列表
  useEffect(() => {
    if (view === "list") startAutoRefresh();
    else stopAutoRefresh();
    return () => stopAutoRefresh();
  }, [view, startAutoRefresh, stopAutoRefresh]);

  /** 行操作「发送到 Repeater」:拉原文 → seedFromEvidence → 跳工作台。 */
  async function sendToRepeater(e: TrafficExchange) {
    if (sending != null) return;
    setSending(e.id);
    try {
      const raw = await api<TrafficDetail>(`/api/traffic/exchange?id=${encodeURIComponent(e.id)}`);
      if (useRepeaterStore.getState().seedFromEvidence(e, raw.req)) {
        push(`已发送到 Repeater:${e.method} ${e.url}`, "success");
        navigate("/repeater");
      } else {
        push(useRepeaterStore.getState().error ?? "请求报文不完整,无法送入请求重发", "error");
      }
    } catch (err) {
      push(err instanceof ApiError ? err.message : "加载流量原文失败", "error");
    } finally {
      setSending(null);
    }
  }

  async function confirmDelete() {
    if (deleteMode === "filter") {
      const n = await deleteHost(filters.host);
      if (n != null) push(`已删除 ${n} 条流量(host 含 ${filters.host})`, "success");
      else push(useTrafficStore.getState().deleteError ?? "删除失败", "error");
    } else if (deleteMode === "all") {
      const r = await deleteAll();
      if (r != null) push(`已清空 ${r.deleted} 条流量${r.reclaimed > 0 ? `,回收 ${formatBytes(r.reclaimed)}` : ""}`, "success");
      else push(useTrafficStore.getState().deleteError ?? "清空失败", "error");
    }
    setDeleteMode(null);
  }

  const totalPages = Math.max(Math.ceil(total / size), 1);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      {/* 状态条:抓包开关 / 代理地址 / 全局总数 */}
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${
            enabled
              ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
              : "border-slate-200 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
          }`}
        >
          <RadioTower className="h-3.5 w-3.5" />
          {enabled ? "抓包进行中" : "抓包未开启"}
        </span>
        {proxy && <span className="font-mono">{proxy}</span>}
        <span>
          已记录 <span className="font-medium tabular-nums text-slate-700 dark:text-slate-200">{count}</span> 条流量
        </span>
        {taskIdScope && !enabled && (
          <span className="text-amber-600 dark:text-amber-400">该任务暂无抓包记录(抓包未开启或作用域内无流量)</span>
        )}
      </div>

      {/* 工具条:视图切换 / host 下拉 / 方法 / 关键词 / 页大小 / 刷新 / 删除(仅全局页) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-slate-300 text-xs dark:border-slate-700">
          <button
            type="button"
            onClick={() => setView("list")}
            aria-pressed={view === "list"}
            className={
              view === "list"
                ? "bg-emerald-600 px-2.5 py-1.5 font-medium text-white"
                : "px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            }
          >
            列表
          </button>
          <button
            type="button"
            onClick={() => setView("stats")}
            aria-pressed={view === "stats"}
            className={
              view === "stats"
                ? "bg-emerald-600 px-2.5 py-1.5 font-medium text-white"
                : "px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            }
          >
            统计
          </button>
        </div>
        <Select
          value={filters.host}
          onChange={(v) => setFilter({ host: v })}
          options={hosts.map((h) => ({ value: h.host, label: `${h.host} (${h.count})` }))}
          placeholder="全部 host"
        />
        <Select
          value={filters.method}
          onChange={(v) => setFilter({ method: v })}
          options={METHODS.map((m) => ({ value: m, label: m }))}
          placeholder="全部方法"
        />
        <div className="w-56">
          <DebouncedSearch
            value={qInput}
            onChange={setQInput}
            onSearch={(v) => setFilter({ q: v })}
            placeholder="搜索 URL / 头 / 正文关键词"
          />
        </div>
        <button
          type="button"
          onClick={() => setAdvOpen((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs ${
            advOpen
              ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
              : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          }`}
        >
          {advOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          高级筛选
        </button>
        {view === "list" && (
          <>
            <Select
              value={String(size)}
              onChange={(v) => setSize(Number(v))}
              options={PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} 条/页` }))}
            />
            <button
              type="button"
              onClick={() => useTrafficStore.getState().load()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              disabled={loading}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              刷新
            </button>
            {!taskIdScope && (
              <>
                <button
                  type="button"
                  onClick={() => setDeleteMode("filter")}
                  disabled={!filters.host.trim() || deleting}
                  title={filters.host.trim() ? undefined : "先在 host 下拉选定目标,再删除其全部流量"}
                  className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1.5 text-xs text-white hover:bg-red-500 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除该目标流量
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteMode("all")}
                  disabled={deleting || count === 0}
                  title={count > 0 ? undefined : "当前没有可清空的流量"}
                  className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
                >
                  清空全部
                </button>
              </>
            )}
            <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">
              {page === 0 ? `${TRAFFIC_AUTO_REFRESH_MS / 1000}s 自动刷新中` : "翻页回看时暂停自动刷新"}
            </span>
          </>
        )}
      </div>

      {/* 高级筛选行:响应正文 / 路径 / 状态段 / 响应长度区间(上游 issue #177 语义);默认收起 */}
      {advOpen && (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">高级筛选</span>
        <input
          className="input w-48"
          placeholder="响应正文包含…"
          value={bodyInput.value}
          onChange={(e) => bodyInput.onChange(e.target.value)}
        />
        <input
          className="input w-40"
          placeholder="路径包含…"
          value={pathInput.value}
          onChange={(e) => pathInput.onChange(e.target.value)}
        />
        <Select
          value={filters.status}
          onChange={(v) => setFilter({ status: v })}
          options={STATUS_BUCKETS.map((s) => ({ value: s, label: s }))}
          placeholder="全部状态"
        />
        <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
          长度
          <input
            className="input w-24"
            type="number"
            min={0}
            placeholder="min"
            value={respMinInput.value}
            onChange={(e) => respMinInput.onChange(e.target.value)}
          />
          –
          <input
            className="input w-24"
            type="number"
            min={0}
            placeholder="max"
            value={respMaxInput.value}
            onChange={(e) => respMaxInput.onChange(e.target.value)}
          />
        </label>
      </div>
      )}

      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      )}

      {view === "stats" ? (
        <TrafficStats />
      ) : (
        <>
      {/* 列表 */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <ResizableTable
          tableId="traffic-history"
          className="w-full text-left text-sm"
          aria-busy={loading}
        >
          <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <SortHead field="ts" label="时间" className="w-40 whitespace-nowrap" />
              <th className="w-20 px-3 py-1">方法</th>
              <th className="w-44 px-3 py-1">host</th>
              <th className="px-3 py-1">URL</th>
              <SortHead field="status" label="状态" className="w-20" />
              <th className="w-32 px-3 py-1">类型</th>
              <SortHead field="resp_len" label="长度" className="w-24 text-right" />
              <th className="w-32 px-3 py-1">操作</th>
            </tr>
          </thead>
          <tbody>
            {exchanges.map((e) => (
              <tr
                key={e.id}
                onClick={() => void selectExchange(e.id)}
                className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60"
              >
                <td className="whitespace-nowrap px-3 py-1 text-xs text-slate-500 dark:text-slate-400">{formatDate(e.ts)}</td>
                <td className="px-3 py-1">
                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800">
                    {e.method}
                  </span>
                </td>
                <td className="max-w-44 truncate px-3 py-1 font-mono text-xs" title={e.host}>
                  {e.host}
                </td>
                <td className="max-w-0 px-3 py-1">
                  <span className="block truncate font-mono text-xs" title={e.url}>
                    {e.url}
                  </span>
                </td>
                <td className={`px-3 py-1 font-mono text-xs font-semibold ${statusTone(e.status)}`}>{e.status}</td>
                <td className="max-w-32 truncate px-3 py-1 text-xs text-slate-500 dark:text-slate-400" title={e.contentType}>
                  {e.contentType || "—"}
                </td>
                <td className="whitespace-nowrap px-3 py-1 text-right text-xs tabular-nums">{formatBytes(e.respLen)}</td>
                <td className="px-3 py-1">
                  <button
                    type="button"
                    aria-label="发送到 Repeater"
                    title="发送到 Repeater"
                    disabled={sending != null}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void sendToRepeater(e);
                    }}
                    className="inline-flex items-center rounded-md border border-slate-300 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {sending === e.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  </button>
                </td>
              </tr>
            ))}
            {exchanges.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-10 text-center text-sm text-slate-400 dark:text-slate-500">
                  {loading ? "加载中…" : "没有匹配的流量"}
                </td>
              </tr>
            )}
          </tbody>
        </ResizableTable>
      </div>

      <Pagination page={page + 1} totalPages={totalPages} total={total} onPage={(p) => setPage(p - 1)} />
        </>
      )}
      <ExchangeDetail onSendToRepeater={(e) => void sendToRepeater(e)} sending={sending} />

      <ConfirmDialog
        open={deleteMode != null}
        title={deleteMode === "all" ? "清空全部流量" : "删除该目标流量"}
        message={
          deleteMode === "all"
            ? `即将删除全部 ${count} 条流量,并回收索引空间。已绑定到漏洞证据的快照不受影响,该操作不可恢复。`
            : `将删除 host 包含「${filters.host}」的全部流量(过滤即删除范围)。已绑定到漏洞证据的快照不受影响,该操作不可恢复。`
        }
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteMode(null)}
      />
    </div>
  );
}
