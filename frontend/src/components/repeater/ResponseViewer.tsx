// components/repeater/ResponseViewer.tsx — 响应查看器。
// 语义对照 up:web/src/components/repeater/repeater-editor.tsx 的响应面板(6997a46):
// - 响应拼回原文展示(状态行 + 头 + 空行 + 正文,buildRawResponse)
// - 传输层失败(server error 字段,HTTP 仍 200)在面板内红字提示;正文截断给提示
import { formatBytes } from "../../lib/formatters";
import { buildRawResponse, useRepeaterStore } from "../../stores/useRepeaterStore";
import CodeBlock from "../common/CodeBlock";
import EmptyState from "../common/EmptyState";

/** 响应状态码配色(与 TrafficHistory 的 statusTone 同语义)。 */
function statusTone(status: number): string {
  if (status >= 500) return "border-red-300 text-red-600 dark:border-red-800 dark:text-red-400";
  if (status >= 400) return "border-amber-300 text-amber-600 dark:border-amber-800 dark:text-amber-400";
  if (status >= 300) return "border-sky-300 text-sky-600 dark:border-sky-800 dark:text-sky-400";
  return "border-emerald-300 text-emerald-600 dark:border-emerald-800 dark:text-emerald-400";
}

export default function ResponseViewer() {
  const response = useRepeaterStore((s) => s.response);
  const sending = useRepeaterStore((s) => s.sending);

  if (sending) {
    return (
      <section className="flex min-h-0 min-w-0 flex-col gap-2" aria-label="响应查看器">
        <div className="flex h-64 items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-emerald-600 dark:border-slate-600 dark:border-t-emerald-400" />
          正在发送请求…
        </div>
      </section>
    );
  }

  if (!response) {
    return (
      <section className="flex min-h-0 min-w-0 flex-col gap-2" aria-label="响应查看器">
        <EmptyState title="还没有响应" hint="发送请求后,响应原文(状态行 + 头 + 正文)会显示在这里。" />
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2" aria-label="响应查看器">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        {response.status > 0 ? (
          <span className={`rounded-md border px-2 py-0.5 font-mono font-semibold ${statusTone(response.status)}`}>
            {response.statusText || response.status}
          </span>
        ) : (
          <span className="rounded-md border border-red-300 px-2 py-0.5 font-mono font-semibold text-red-600 dark:border-red-800 dark:text-red-400">
            发送失败
          </span>
        )}
        <span>{response.elapsedMs} ms</span>
        <span>{formatBytes(response.bodyBytes)}</span>
        {response.bodyTruncated && <span className="text-amber-600 dark:text-amber-400">响应正文被截断(仅展示前 2 MiB)</span>}
        <span className="ml-auto min-w-0 truncate font-mono text-[11px]" title={response.url}>
          {response.url}
        </span>
      </div>
      {response.error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {response.error}
        </p>
      )}
      <CodeBlock code={buildRawResponse(response)} language="http" maxHeight="36rem" />
    </section>
  );
}
