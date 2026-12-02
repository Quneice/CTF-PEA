import { useEffect, useState } from 'react';
import { Check, Copy, Download, FileText, Loader2, RefreshCw } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import { renderMarkdown } from '@/lib/markdown';
import { apiDownload } from '@/lib/download';
import { useTaskReportStore } from '@/stores/useTaskReportStore';
import { useToastStore } from '@/stores/useToastStore';

// 报告 tab:任务终态后服务端自动生成的渗透测试报告(GET /api/report?task=<id>)。
// 三态:markdown 渲染 / 生成中轮询(store) / 失败重试。
// terminal=true(终态任务)提供「重新生成」;下载走 download=1 attachment。
// up:detail/_tabs/report-tab.tsx 桌面化;另存走 lib/download apiDownload(blob 流)。

export default function ReportTab({ taskId, terminal = false }: { taskId: string; terminal?: boolean }) {
  const { text, loading, generating, error, load, generate } = useTaskReportStore();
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

  const regenerate = () => {
    void generate(taskId).catch((e: Error) => push(`重新生成失败:${e.message}`, 'error'));
  };

  const busy = loading || generating;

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
                  void apiDownload(`/api/report?task=${encodeURIComponent(taskId)}&download=1`).catch(
                    (e: Error) => push(`下载失败:${e.message}`, 'error'),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/40 dark:text-emerald-300 dark:hover:bg-emerald-500/10"
              >
                <Download className="h-3.5 w-3.5" />
                下载 .md
              </button>
            </>
          )}
          {terminal && !busy && (
            <button
              type="button"
              onClick={regenerate}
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
        {busy ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 py-16 text-sm text-slate-500 dark:border-slate-700">
            <Loader2 className="h-8 w-8 animate-spin opacity-50" />
            {generating ? '报告生成中,完成后自动展示…' : '加载中…'}
          </div>
        ) : error ? (
          <EmptyState
            icon={FileText}
            title={`报告加载失败:${error}`}
            hint="任务结束后会自动生成报告;已结束的任务可用右侧「重新生成」重试。"
          />
        ) : text ? (
          <div className="markdown-body max-h-[65vh] overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-700 dark:bg-slate-800/40">
            {renderMarkdown(text)}
          </div>
        ) : (
          <EmptyState
            icon={FileText}
            title="暂无报告"
            hint="任务结束(完成/超时)后会自动生成渗透测试报告;已结束的任务可点「重新生成」立即生成。"
          />
        )}
      </div>
    </div>
  );
}
