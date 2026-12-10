// components/traffic/CapturedTrafficViewer.tsx — 证据流量正文查看器(内容组件,无弹层)。
// 语义对照 up:web/src/components/traffic-evidence-viewer.tsx TrafficEvidenceViewer(6997a46):
// - GET /api/exploration/findings/{id}/traffic/{bindingId}        → {binding, request, response}
// - GET …/traffic/{bindingId}/body?side=request|response&offset=   → 大报文分页,滚动到底自动追加拼接
// - GET …/traffic/{bindingId}/body?side=…&download=1              → 下载完整正文(数据由 store 承载)
import { useEffect, useRef, type ReactNode } from "react";
import { Download, Loader2 } from "lucide-react";
import { ApiError } from "../../lib/api";
import { apiDownload } from "../../lib/download";
import { formatDate } from "../../lib/formatters";
import { useFindingTrafficStore, type TrafficSide } from "../../stores/useFindingTrafficStore";
import CodeBlock from "../common/CodeBlock";

/** 正文面板:头块 + 已加载正文(CodeBlock http 分段),滚动到底续拉下一页。 */
function BodyPane({ side, onDownload }: { side: TrafficSide; onDownload: () => void }) {
  const detail = useFindingTrafficStore((s) => s.detail);
  const bodyLoading = useFindingTrafficStore((s) => s.bodyLoading);
  const loadMoreBody = useFindingTrafficStore((s) => s.loadMoreBody);
  const rootRef = useRef<HTMLDivElement>(null);
  // 滚动回调走 ref,避免监听器随渲染反复重挂
  const moreRef = useRef(() => {});
  moreRef.current = () => {
    void loadMoreBody(side);
  };
  const preview = side === "request" ? detail?.request : detail?.response;
  const head = side === "request" ? detail?.binding.snapshot.reqHead : detail?.binding.snapshot.respHead;
  const canLoadMore = Boolean(preview?.truncated && !preview?.binary);

  useEffect(() => {
    const el = rootRef.current?.querySelector<HTMLElement>('[data-testid="code-scroll"]');
    if (!el || !canLoadMore) return;
    const onScroll = () => {
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 32) moreRef.current();
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [canLoadMore, preview?.content]);

  if (!detail || !preview) return null;
  const raw = `${head?.trimEnd() ?? ""}\n\n${preview.content}`;
  return (
    <div ref={rootRef} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {side === "request" ? "请求 Request" : "响应 Response"}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            正文 {preview.total.toLocaleString()} 字节
            {preview.truncated ? " · 当前为预览" : ""}
            {preview.binary ? " · 二进制正文" : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onDownload}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Download className="h-3.5 w-3.5" />
          下载完整正文
        </button>
      </div>
      <CodeBlock code={raw} language="http" maxHeight="20rem" />
      {canLoadMore && (
        <button
          type="button"
          onClick={() => moreRef.current()}
          disabled={bodyLoading != null}
          className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          {bodyLoading === side && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          加载更多正文
        </button>
      )}
    </div>
  );
}

function LoadingBlock(): ReactNode {
  return <div className="h-56 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />;
}

/** 证据正文查看器:详情 + 两侧大报文分页追加;bindingId 空时不渲染(由 Modal 封装控制开关)。 */
export default function CapturedTrafficViewer({ findingId, bindingId }: { findingId: string; bindingId: string | null }) {
  const detail = useFindingTrafficStore((s) => s.detail);
  const detailLoading = useFindingTrafficStore((s) => s.detailLoading);
  const detailError = useFindingTrafficStore((s) => s.detailError);
  const loadDetail = useFindingTrafficStore((s) => s.loadDetail);
  const clearDetail = useFindingTrafficStore((s) => s.clearDetail);
  const loadedFindingId = useFindingTrafficStore((s) => s.detail?.binding.findingId);
  const loadedBindingId = useFindingTrafficStore((s) => s.detail?.binding.id);

  useEffect(() => {
    if (!findingId || !bindingId) {
      clearDetail();
      return;
    }
    // 目标与当前详情不同才重新拉取,避免父组件重渲染时反复请求
    if (loadedFindingId === findingId && loadedBindingId === bindingId) return;
    void loadDetail(findingId, bindingId);
  }, [findingId, bindingId, loadedFindingId, loadedBindingId, loadDetail, clearDetail]);

  if (!bindingId) return null;
  return (
    <div className="flex flex-col gap-4">
      {detailError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {detailError}
        </div>
      ) : detailLoading ? (
        <LoadingBlock />
      ) : detail ? (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="break-all font-mono">{detail.binding.snapshot.url || "(无 URL)"}</span>
            <span>
              采集时间：
              {detail.binding.snapshot.capturedAt > 0
                ? formatDate(new Date(detail.binding.snapshot.capturedAt * 1000).toISOString())
                : "未知"}
            </span>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
            {(["request", "response"] as const).map((side) => (
              <BodyPane
                key={side}
                side={side}
                onDownload={() => {
                  void apiDownload(
                    `/api/exploration/findings/${encodeURIComponent(findingId)}/traffic/${encodeURIComponent(detail.binding.id)}/body?side=${side}&download=1`,
                  ).catch((e: unknown) => {
                    if (e instanceof ApiError) window.alert(`下载失败：${e.message}`);
                  });
                }}
              />
            ))}
          </div>
        </>
      ) : (
        <LoadingBlock />
      )}
    </div>
  );
}
