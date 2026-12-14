// components/traffic/TrafficPickerDialog.tsx — 全局流量挑选绑定弹窗。
// 语义对照 up:web/src/components/traffic-picker-dialog.tsx(6997a46):
// - GET /api/traffic?page=&size=&host=&method=&q=   筛选抓包记录(跨页保留勾选)
// - 预览走 GET /api/traffic/exchange?id=({req,resp} 原文)——堆叠弹层 z-[60]
// - 确认 → POST /api/exploration/findings/{id}/traffic,body {traffic_refs:[{traffic_id,role,note}]}
//   (server db.TrafficRef 字段为 traffic_id,非上游 exchange_id)
import { useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { ApiError, api } from "../../lib/api";
import { formatDate } from "../../lib/formatters";
import ResizableTable from "../common/ResizableTable";
import type { TrafficDetail, TrafficResp } from "../../lib/types";
import { useFindingTrafficStore, type TrafficRefInput } from "../../stores/useFindingTrafficStore";
import CodeBlock from "../common/CodeBlock";
import Modal from "../common/Modal";
import Select from "../common/Select";

const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
const PAGE_SIZE = 25;
const DEBOUNCE_MS = 250;

/** 全局流量原文预览:堆叠在 picker 之上,用更高 z-index(z-[60],Modal 是 z-50)。 */
function ExchangePreviewModal({ exchangeId, onClose }: { exchangeId: string | null; onClose: () => void }) {
  const [detail, setDetail] = useState<TrafficDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!exchangeId) {
      setDetail(null);
      setError("");
      return;
    }
    let active = true;
    api<TrafficDetail>(`/api/traffic/exchange?id=${encodeURIComponent(exchangeId)}`)
      .then((d) => {
        if (active) setDetail(d);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof ApiError ? e.message : "加载失败");
      });
    return () => {
      active = false;
    };
  }, [exchangeId]);

  if (!exchangeId) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="预览流量"
        className="max-h-[85vh] w-[64rem] max-w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold">预览流量（ID：{exchangeId}，绑定时会保存完整正文）</h2>
          <button type="button" aria-label="关闭预览" onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">
          {error ? (
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          ) : !detail ? (
            <div className="h-56 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="min-w-0">
                <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">请求 Request</p>
                <CodeBlock code={detail.req} language="http" maxHeight="24rem" />
              </div>
              <div className="min-w-0">
                <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">响应 Response</p>
                <CodeBlock code={detail.resp} language="http" maxHeight="24rem" />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface TrafficPickerDialogProps {
  findingId: string;
  open: boolean;
  onClose: () => void;
}

/** 全局流量筛选挑选 → 批量绑定到漏洞证据。 */
export default function TrafficPickerDialog({ findingId, open, onClose }: TrafficPickerDialogProps) {
  const bindings = useFindingTrafficStore((s) => s.bindings);
  const mutating = useFindingTrafficStore((s) => s.mutating);
  const mutateError = useFindingTrafficStore((s) => s.mutateError);
  const conflict = useFindingTrafficStore((s) => s.conflict);
  const bind = useFindingTrafficStore((s) => s.bind);

  const [host, setHost] = useState("");
  const [method, setMethod] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<TrafficResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);

  // 已绑定的抓包记录不可重复绑定(按快照的原始 traffic id)
  const alreadyBound = new Set(bindings.map((b) => b.snapshot.sourceTrafficId));
  const rows = data?.exchanges ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(Math.ceil(total / PAGE_SIZE), 1);

  // 打开时重置筛选与勾选;筛选变化防抖后拉列表
  useEffect(() => {
    if (!open) return;
    setHost("");
    setMethod("");
    setQuery("");
    setPage(0);
    setSelected(new Set());
    setPreviewId(null);
    setError("");
  }, [open, findingId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE) });
      if (host.trim()) params.set("host", host.trim());
      if (method) params.set("method", method);
      if (query.trim()) params.set("q", query.trim());
      api<TrafficResp>(`/api/traffic?${params.toString()}`)
        .then((d) => {
          if (active) {
            setData(d);
            setLoading(false);
          }
        })
        .catch((e: unknown) => {
          if (active) {
            setError(e instanceof ApiError ? e.message : "加载失败");
            setLoading(false);
          }
        });
    }, DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, page, host, method, query]);

  if (!open) return null;

  function toggle(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function save() {
    const refs: TrafficRefInput[] = [...selected].map((trafficId) => ({ trafficId, role: "supporting" as const, note: "" }));
    const ok = await bind(findingId, refs);
    if (ok) onClose();
  }

  const pageSelectedAll = rows.filter((e) => !alreadyBound.has(e.id)).length > 0
    && rows.filter((e) => !alreadyBound.has(e.id)).every((e) => selected.has(e.id));

  return (
    <Modal open onClose={onClose} title="绑定流量" width="72rem">
      <p className="-mt-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
        筛选并多选请求/响应，已选记录会跨页保留。绑定后可设置用途、说明和顺序。
      </p>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          目标 host
          <input
            className="input w-52"
            value={host}
            placeholder="如 target.example.com"
            onChange={(e) => {
              setHost(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          请求方法
          <Select
            value={method}
            placeholder="全部方法"
            options={METHODS.map((m) => ({ value: m, label: m }))}
            onChange={(v) => {
              setMethod(v);
              setPage(0);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
          关键词
          <input
            className="input w-64"
            value={query}
            placeholder="URL / 正文关键词"
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </label>
      </div>
      {(error || conflict || mutateError) && (
        <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error || conflict || mutateError}</p>
      )}
      <div className="max-h-[45vh] overflow-auto rounded-lg border border-slate-200 dark:border-slate-800" aria-busy={loading}>
        <ResizableTable tableId="traffic-picker" className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <th className="w-10 px-3 py-2">
                <input
                  type="checkbox"
                  aria-label="选择本页未绑定流量"
                  disabled={loading || mutating}
                  checked={pageSelectedAll}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const r of rows) {
                        if (alreadyBound.has(r.id)) continue;
                        if (checked) next.add(r.id);
                        else next.delete(r.id);
                      }
                      return next;
                    });
                  }}
                />
              </th>
              <th className="px-3 py-2">方法 / URL</th>
              <th className="w-40 px-3 py-2">时间</th>
              <th className="w-16 px-3 py-2">状态码</th>
              <th className="w-16 px-3 py-2">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const bound = alreadyBound.has(e.id);
              return (
                <tr key={e.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`选择流量 ${e.id}`}
                      disabled={bound || mutating}
                      checked={selected.has(e.id) || bound}
                      onChange={(ev) => toggle(e.id, ev.target.checked)}
                    />
                  </td>
                  <td className="max-w-0 px-3 py-2">
                    <span className="block truncate font-mono text-xs" title={`${e.method} ${e.url}`}>
                      {e.method} {e.url}
                    </span>
                    {bound && (
                      <span className="ml-1 rounded border border-emerald-200 bg-emerald-50 px-1 text-[10px] text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        已绑定
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{formatDate(e.ts)}</td>
                  <td className="px-3 py-2 text-xs">{e.status}</td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="text-xs text-emerald-700 hover:underline dark:text-emerald-400"
                      onClick={() => setPreviewId(e.id)}
                    >
                      预览
                    </button>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-sm text-slate-400 dark:text-slate-500">
                  {loading ? "加载中…" : "没有匹配的流量"}
                </td>
              </tr>
            )}
          </tbody>
        </ResizableTable>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-slate-600 dark:text-slate-300">
          已选 {selected.size} 条 · 共 {total} 条
        </span>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <button
            type="button"
            aria-label="上一页"
            disabled={loading || page === 0}
            onClick={() => setPage((p) => p - 1)}
            className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            上一页
          </button>
          <span>
            第 {page + 1} / {totalPages} 页
          </span>
          <button
            type="button"
            aria-label="下一页"
            disabled={loading || page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            下一页
          </button>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          取消
        </button>
        <button
          type="button"
          disabled={mutating || selected.size === 0}
          onClick={() => void save()}
          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {mutating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          绑定 {selected.size} 条流量
        </button>
      </div>
      <ExchangePreviewModal exchangeId={previewId} onClose={() => setPreviewId(null)} />
    </Modal>
  );
}
