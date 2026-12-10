// components/httpintercept/PendingQueue.tsx — 挂起队列:方法/URL/方向/倒计时,
// 点击选中送入右侧 raw 编辑器。倒计时据 deadline 每秒重渲染(超时由 server 自动放行)。
import { useEffect, useState } from "react";
import { useHttpInterceptStore, type PendingEntryDto } from "../../stores/useHttpInterceptStore";

function remainSeconds(e: PendingEntryDto): number {
  const dl = Date.parse(e.deadline);
  if (Number.isNaN(dl)) return 0;
  return Math.max(0, Math.ceil((dl - Date.now()) / 1000));
}

export default function PendingQueue() {
  const pending = useHttpInterceptStore((s) => s.pending);
  const selectedId = useHttpInterceptStore((s) => s.selectedId);
  const select = useHttpInterceptStore((s) => s.select);
  const [, tick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => tick((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);

  if (!pending.length) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-400 dark:border-slate-700">
        队列为空:开启拦截后,命中的请求/响应会挂起在这里等待决策
      </div>
    );
  }

  return (
    <ul className="min-h-0 flex-1 divide-y divide-slate-100 overflow-auto rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
      {pending.map((e) => {
        const remain = remainSeconds(e);
        const selected = e.id === selectedId;
        return (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => select(e.id)}
              className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800 ${
                selected ? "bg-emerald-50 dark:bg-emerald-900/30" : ""
              }`}
            >
              <span className="w-12 shrink-0 font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {e.method}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{e.url}</span>
              {e.direction === "response" && e.status_code ? (
                <span className="shrink-0 rounded bg-slate-100 px-1 text-xs dark:bg-slate-800">{e.status_code}</span>
              ) : null}
              <span
                className={`shrink-0 rounded px-1 text-xs ${
                  e.direction === "request"
                    ? "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300"
                    : "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300"
                }`}
              >
                {e.direction === "request" ? "请求" : "响应"}
              </span>
              <span className={`w-16 shrink-0 text-right text-xs ${remain <= 5 ? "text-rose-500" : "text-slate-400"}`}>
                剩余 {remain}s
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
