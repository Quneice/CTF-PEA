// components/repeater/RepeaterWorkbench.tsx — 请求重发工作台(双栏 + 历史)。
// 语义对照 up:web/src/components/repeater/repeater-workspace.tsx(6997a46):
// - 挂载时 hydrate() 从 localStorage 恢复工作台(草稿/响应/历史,useRepeaterStore 手动持久化)
// - 左请求编辑器 / 右响应查看器;历史(封顶 20)点击还原请求与响应
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { History, RotateCcw, Target, Trash2 } from "lucide-react";
import { formatBytes, formatDate } from "../../lib/formatters";
import { useRepeaterStore } from "../../stores/useRepeaterStore";
import EmptyState from "../common/EmptyState";
import RequestEditor from "./RequestEditor";
import ResponseViewer from "./ResponseViewer";

export default function RepeaterWorkbench() {
  const navigate = useNavigate();
  const hydrate = useRepeaterStore((s) => s.hydrate);
  const history = useRepeaterStore((s) => s.history);
  const response = useRepeaterStore((s) => s.response);
  const requestText = useRepeaterStore((s) => s.requestText);
  const restoreHistory = useRepeaterStore((s) => s.restoreHistory);
  const clearHistory = useRepeaterStore((s) => s.clearHistory);
  const clearDraft = useRepeaterStore((s) => s.clearDraft);

  // localStorage 恢复仅挂载时一次(hydrate 幂等)
  useEffect(() => {
    hydrate();
  }, [hydrate]);

  const hasDraft = requestText !== "" || response != null;

  return (
    <div className="flex min-h-0 flex-col gap-4">
      {/* 工作台头部:说明 + 草稿/历史操作 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">请求重发</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            编辑原始请求并重发;走录制代理时,重发流量会重新进入抓包与证据链。
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2 text-xs">
          {requestText !== "" && (
            <button
              type="button"
              onClick={() => {
                useRepeaterStore.getState().sendToFuzzer();
                navigate("/fuzzer");
              }}
              title="把当前报文送入爆破工作台作为请求模板"
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Target className="h-3.5 w-3.5" />
              发送到 Fuzzer
            </button>
          )}
          {hasDraft && (
            <button
              type="button"
              onClick={clearDraft}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              清空草稿
            </button>
          )}
          <button
            type="button"
            onClick={clearHistory}
            disabled={history.length === 0}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Trash2 className="h-3.5 w-3.5" />
            清空历史
          </button>
        </div>
      </div>

      {/* 双栏:请求编辑器 / 响应查看器 */}
      <div className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-2">
        <RequestEditor />
        <ResponseViewer />
      </div>

      {/* 发送历史(封顶 20,localStorage 持久化) */}
      <section className="flex flex-col gap-2" aria-label="发送历史">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <History className="h-3.5 w-3.5" />
          发送历史({history.length})
          <span className="text-slate-400 dark:text-slate-500">点击一条还原当时的请求与响应</span>
        </div>
        {history.length === 0 ? (
          <EmptyState title="还没有发送记录" hint="发送请求后会按时间倒序记录在这里(最多 20 条)。" />
        ) : (
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {history.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => restoreHistory(entry.id)}
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
                >
                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800">
                    {entry.method}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-slate-700 dark:text-slate-200" title={entry.url}>
                    {entry.url}
                  </span>
                  {entry.response.status > 0 ? (
                    <span className="tabular-nums font-mono text-slate-500 dark:text-slate-400">{entry.response.status}</span>
                  ) : (
                    <span className="text-red-600 dark:text-red-400">失败</span>
                  )}
                  <span className="tabular-nums text-slate-400 dark:text-slate-500">{entry.response.elapsedMs} ms</span>
                  <span className="tabular-nums text-slate-400 dark:text-slate-500">{formatBytes(entry.response.bodyBytes)}</span>
                  <span className="text-slate-400 dark:text-slate-500">{formatDate(entry.at)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
