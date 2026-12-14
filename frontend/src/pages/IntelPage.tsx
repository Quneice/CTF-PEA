// pages/IntelPage.tsx — 敏感信息中心：自动扫描（流量/工具产物）+ AI 记录的统一视图。
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Copy, Download, RefreshCw, ScanSearch } from "lucide-react";
import Drawer from "@/components/common/Drawer";
import DebouncedSearch from "@/components/common/DebouncedSearch";
import EmptyState from "@/components/common/EmptyState";
import Pagination from "@/components/common/Pagination";
import ResizableTable from "@/components/common/ResizableTable";
import Select from "@/components/common/Select";
import { formatDate } from "@/lib/formatters";
import {
  INTEL_STATUS_OPTIONS,
  INTEL_TYPE_OPTIONS,
  intelStatusBadgeClass,
  intelStatusLabel,
  intelTypeBadgeClass,
  intelTypeLabel,
  intelValuePreview,
  mapIntelRow,
} from "@/lib/intelTypes";
import { listIntelItems } from "@/lib/api";
import type { RawAssetIntelItem } from "@/lib/assetMappers";
import type { AssetIntelItem } from "@/lib/types";
import { useIntelStore } from "@/stores/useIntelStore";

const POLL_MS = 20000;

export default function IntelPage() {
  const items = useIntelStore((s) => s.items);
  const counts = useIntelStore((s) => s.counts);
  const total = useIntelStore((s) => s.total);
  const loading = useIntelStore((s) => s.loading);
  const error = useIntelStore((s) => s.error);
  const typeFilter = useIntelStore((s) => s.typeFilter);
  const statusFilter = useIntelStore((s) => s.statusFilter);
  const query = useIntelStore((s) => s.query);
  const page = useIntelStore((s) => s.page);
  const pageSize = useIntelStore((s) => s.pageSize);
  const scanEnabled = useIntelStore((s) => s.scanEnabled);
  const scanBusy = useIntelStore((s) => s.scanBusy);
  const [searchDraft, setSearchDraft] = useState(query);
  const [selected, setSelected] = useState<AssetIntelItem | null>(null);
  const [searchParams] = useSearchParams();
  const taskId = Number(searchParams.get("task_id")) || undefined;
  const assetId = Number(searchParams.get("asset_id")) || undefined;

  useEffect(() => {
    useIntelStore.getState().reset();
    useIntelStore.getState().setScope(taskId, assetId);
    setSearchDraft("");
    setSelected(null);
    void useIntelStore.getState().loadScanState();
  }, [taskId, assetId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void useIntelStore.getState().load();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const totalTypes = useMemo(() => Object.values(counts).reduce((a, b) => a + b, 0), [counts]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const copy = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
    } catch {
      // 明文仍可直接选中复制
    }
  };

  const exportCSV = async () => {
    const rows: AssetIntelItem[] = [];
    const limit = 200;
    let offset = 0;
    try {
      for (let i = 0; i < 10; i++) {
        const res = await listIntelItems({
          intel_type: typeFilter || undefined,
          status: statusFilter || undefined,
          q: query || undefined,
          task_id: taskId,
          asset_id: assetId,
          limit,
          offset,
        });
        const batch = ((res.items ?? []) as RawAssetIntelItem[]).map(mapIntelRow);
        rows.push(...batch);
        if (batch.length < limit || rows.length >= (res.total ?? 0)) break;
        offset += limit;
      }
    } catch {
      return;
    }
    const header = ["类型", "标题", "值", "来源", "来源URL", "关联资产", "状态", "置信度", "采集时间"];
    // 防 CSV 公式注入：目标数据可能以 = + - @ 开头。
    const cell = (v: unknown) => {
      let s = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [header.map(cell).join(",")];
    for (const it of rows) {
      lines.push(
        [
          intelTypeLabel(it.intelType),
          it.title,
          it.value,
          it.source ?? "",
          it.sourceUrl ?? "",
          it.relatedAssetId ? `#${it.relatedAssetId}` : "",
          intelStatusLabel(it.status),
          it.confidence,
          it.collectedAt ?? "",
        ]
          .map(cell)
          .join(","),
      );
    }
    const blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `intel-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateStatus = async (status: string) => {
    if (!selected) return;
    const ok = await useIntelStore.getState().updateStatus(selected.id, status);
    if (ok) setSelected({ ...selected, status });
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">情报中心</h1>
        <span className="text-xs text-slate-400">自动收集 JS / 流量 / 工具产物中的密钥、PII、公司与用户数据；AI 也可主动记录</span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            aria-pressed={scanEnabled}
            onClick={() => void useIntelStore.getState().toggleScan()}
            className={`rounded-md border px-2.5 py-1.5 text-xs ${
              scanEnabled
                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-400"
                : "border-slate-300 text-slate-500 dark:border-slate-700"
            }`}
            title="流量响应自动扫描开关"
          >
            自动扫描：{scanEnabled ? "开" : "关"}
          </button>
          <button
            type="button"
            disabled={scanBusy}
            onClick={() => void useIntelStore.getState().rescan()}
            className="flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="把扫描游标归零，重新扫描全部历史流量"
          >
            <ScanSearch className="h-3.5 w-3.5" />
            回扫历史
          </button>
          <button
            type="button"
            onClick={() => void useIntelStore.getState().load()}
            className="rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            title="刷新"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void exportCSV()}
            className="flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="导出当前筛选结果（最多 2000 条）"
          >
            <Download className="h-3.5 w-3.5" />
            导出 CSV
          </button>
        </div>
      </header>

      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-400">
        情报为明文敏感数据（含密钥 / PII），仅限授权范围内使用；请勿外传。
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => useIntelStore.getState().setTypeFilter("")}
          className={`rounded-full px-2.5 py-1 text-xs ${
            typeFilter === "" ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          }`}
        >
          全部 {totalTypes}
        </button>
        {INTEL_TYPE_OPTIONS.filter((o) => (counts[o.value] ?? 0) > 0 || typeFilter === o.value).map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => useIntelStore.getState().setTypeFilter(o.value)}
            className={`rounded-full px-2.5 py-1 text-xs ${intelTypeBadgeClass(o.value)} ${
              typeFilter === o.value ? "ring-2 ring-slate-400 dark:ring-slate-500" : ""
            }`}
          >
            {o.label} {counts[o.value] ?? 0}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-64">
          <DebouncedSearch
            value={searchDraft}
            onChange={setSearchDraft}
            onSearch={(v) => useIntelStore.getState().setQuery(v)}
            placeholder="搜索标题 / 值 / 来源 URL"
          />
        </div>
        <div className="w-40">
          <Select
            value={typeFilter}
            onChange={(v) => useIntelStore.getState().setTypeFilter(v)}
            options={INTEL_TYPE_OPTIONS}
            placeholder="全部类型"
          />
        </div>
        <div className="w-32">
          <Select
            value={statusFilter}
            onChange={(v) => useIntelStore.getState().setStatusFilter(v)}
            options={INTEL_STATUS_OPTIONS}
            placeholder="全部状态"
          />
        </div>
        {taskId ? <span className="text-xs text-slate-400">任务 #{taskId}</span> : null}
        {assetId ? <span className="text-xs text-slate-400">资产 #{assetId}</span> : null}
      </div>

      {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/40">{error}</p> : null}

      {loading && items.length === 0 ? (
        <div className="h-40 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : items.length === 0 ? (
        <EmptyState
          title="暂无敏感信息"
          hint="开启流量扫描后，JS / 接口响应中的密钥、手机号、邮箱等会自动进入这里；AI 也可通过 record_asset_intel 写入。"
        />
      ) : (
        <>
          <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <ResizableTable tableId="intel-center" className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900">
                <tr>
                  <th className="px-3 py-2">类型</th>
                  <th className="px-3 py-2">标题</th>
                  <th className="px-3 py-2">值</th>
                  <th className="px-3 py-2">来源</th>
                  <th className="px-3 py-2">关联资产</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2">采集时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((it) => (
                  <tr
                    key={it.id}
                    onClick={() => setSelected(it)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900/60"
                  >
                    <td className="px-3 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-[11px] ${intelTypeBadgeClass(it.intelType)}`}>
                        {intelTypeLabel(it.intelType)}
                      </span>
                    </td>
                    <td className="max-w-64 px-3 py-2">
                      <div className="truncate" title={it.title}>{it.title || "—"}</div>
                    </td>
                    <td className="max-w-72 px-3 py-2">
                      <div className="truncate font-mono text-xs text-slate-700 dark:text-slate-300" title={it.value}>
                        {intelValuePreview(it.value)}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-500">{it.source || "—"}</td>
                    <td className="px-3 py-2 text-xs">{it.relatedAssetId ? `#${it.relatedAssetId}` : "—"}</td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-[11px] ${intelStatusBadgeClass(it.status)}`}>
                        {intelStatusLabel(it.status)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-400">{it.collectedAt ? formatDate(it.collectedAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </ResizableTable>
          </div>
          <Pagination page={page} totalPages={totalPages} total={total} onPage={(p) => useIntelStore.getState().setPage(p)} />
        </>
      )}

      <Drawer open={selected != null} onClose={() => setSelected(null)} title="敏感信息详情" width="36rem">
        {selected ? (() => {
          const context = typeof selected.attributes?.context === "string" ? selected.attributes.context : "";
          // 来源 URL 来自目标/AI 数据，仅允许 http(s)，避免 javascript: 链接。
          const sourceUrl = selected.sourceUrl && /^https?:\/\//i.test(selected.sourceUrl) ? selected.sourceUrl : "";
          return (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded px-2 py-0.5 text-xs ${intelTypeBadgeClass(selected.intelType)}`}>
                {intelTypeLabel(selected.intelType)}
              </span>
              <span className={`rounded px-2 py-0.5 text-xs ${intelStatusBadgeClass(selected.status)}`}>
                {intelStatusLabel(selected.status)}
              </span>
              <span className="text-xs text-slate-400">置信度 {selected.confidence}</span>
              <span className="text-xs text-slate-400">敏感级 {selected.sensitivity}</span>
            </div>
            <div>
              <div className="mb-1 text-xs text-slate-400">标题</div>
              <div className="font-medium">{selected.title}</div>
            </div>
            <div>
              <div className="mb-1 flex items-center gap-2 text-xs text-slate-400">
                值
                <button
                  type="button"
                  onClick={() => void copy(selected.value)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
                  title="复制"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md border border-slate-200 bg-slate-50 p-2 font-mono text-xs dark:border-slate-800 dark:bg-slate-950">
                {selected.value || "—"}
              </pre>
            </div>
            {context ? (
              <div>
                <div className="mb-1 text-xs text-slate-400">上下文</div>
                <p className="break-all rounded-md border border-slate-200 p-2 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                  {context}
                </p>
              </div>
            ) : null}
            <dl className="grid grid-cols-[6rem_1fr] gap-y-1 text-xs">
              <dt className="text-slate-400">来源</dt>
              <dd>{selected.source || "—"}</dd>
              <dt className="text-slate-400">来源 URL</dt>
              <dd className="break-all">
                {sourceUrl ? (
                  <a className="text-sky-600 hover:underline dark:text-sky-400" href={sourceUrl} target="_blank" rel="noreferrer">
                    {sourceUrl}
                  </a>
                ) : (
                  "—"
                )}
              </dd>
              <dt className="text-slate-400">任务</dt>
              <dd>{selected.taskId ? <Link className="text-sky-600 hover:underline dark:text-sky-400" to={`/tasks/${selected.taskId}`}>#{selected.taskId}</Link> : "—"}</dd>
              <dt className="text-slate-400">关联资产</dt>
              <dd>{selected.relatedAssetId ? `#${selected.relatedAssetId}` : "—"}</dd>
              <dt className="text-slate-400">采集时间</dt>
              <dd>{selected.collectedAt ? formatDate(selected.collectedAt) : "—"}</dd>
            </dl>
            <div className="flex gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <button type="button" onClick={() => void updateStatus("confirmed")} className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700">
                确认
              </button>
              <button type="button" onClick={() => void updateStatus("dismissed")} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
                忽略
              </button>
              <button type="button" onClick={() => void updateStatus("suspected")} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
                标记疑似
              </button>
            </div>
          </div>
          );
        })() : null}
      </Drawer>
    </div>
  );
}
