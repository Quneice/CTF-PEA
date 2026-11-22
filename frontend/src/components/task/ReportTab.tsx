import { useEffect, useState } from 'react';
import { Check, Copy, Download, FileText, RefreshCw } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import { renderMarkdown } from '@/lib/markdown';
import { apiDownload } from '@/lib/download';
import { useTaskReportStore } from '@/stores/useTaskReportStore';
import { useToastStore } from '@/stores/useToastStore';

// 报告 tab:GET /api/report?task=<id> 的 markdown 报告,渲染 + 复制 + 另存。
// up:detail/_tabs/report-tab.tsx 桌面化;另存走 lib/download apiDownload(blob 流)。

export default function ReportTab({ taskId }: { taskId: string }) {
  const { text, loading, error, load } = useTaskReportStore();
  const push = useToastStore((s) => s.push);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void load(taskId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      push('已复制 Markdown', 'success');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      push('复制失败,请手动选择文本复制', 'error');
    }
  };

  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* 面板头 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <FileText className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          渗透测试报告(Markdown)
        </h3>
        <div className="flex gap-2">
          {text && (
            <>
              <button
                type="button"
                onClick={() => void copy()}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                复制
              </button>
              <button
                type="button"
                onClick={() =>
                  void apiDownload(`/api/report?task=${encodeURIComponent(taskId)}`).catch((e: Error) =>
                    push(`另存失败:${e.message}`, 'error'),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                另存
              </button>
            </>
          )}
          {(error || (!loading && !text)) && (
            <button
              type="button"
              onClick={() => void load(taskId)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新生成
            </button>
          )}
        </div>
      </div>

      {/* 内容 */}
      <div className="p-4">
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 py-16 text-sm text-slate-500 dark:border-slate-700">
            <FileText className="h-8 w-8 opacity-40" />
            加载中…
          </div>
        ) : error ? (
          <EmptyState
            icon={FileText}
            title={`报告加载失败:${error}`}
            hint="任务运行中会先生成基础报告;确认任务仍在或已完成后可重试。"
          />
        ) : text ? (
          <div className="markdown-body max-h-[65vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-700 dark:bg-slate-800/40">
            {renderMarkdown(text)}
          </div>
        ) : (
          <EmptyState icon={FileText} title="暂无报告" hint="任务产生发现后即可生成渗透测试报告。" />
        )}
      </div>
    </div>
  );
}
