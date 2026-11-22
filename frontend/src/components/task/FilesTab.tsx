import { useEffect, useState } from "react";
import { Download, FolderTree, History, RefreshCw } from "lucide-react";
import type { TaskTabProps } from "@/components/task/tabRegistry";
import FileTree from "@/components/task/files/FileTree";
import FilePreview from "@/components/task/files/FilePreview";
import { useTaskFilesStore } from "@/stores/useTaskFilesStore";
import { formatBytes } from "@/lib/formatters";

// 文件 tab:目录树 / 最近文件 双模式 + 文件预览 + zip 打包下载。
// 语义对照 up:web/src/app/(main)/function/tasks/detail/_tabs/files-tab.tsx(6997a46,366 行):
// - 汇总行(文件数/体积)来自 /files/all;missing(任务尚无工作区)时禁用打包下载
// - 打包下载走 server /files/archive(brief 记为 files/all?archive=1,以 server 注册为准)
// - 预览弹层在 components/task/files/FilePreview(文本 CodeBlock / 图片内联 / 二进制提示)
export default function FilesTab({ taskId }: TaskTabProps) {
  const open = useTaskFilesStore((s) => s.open);
  const refresh = useTaskFilesStore((s) => s.refresh);
  const downloadArchive = useTaskFilesStore((s) => s.downloadArchive);
  const summary = useTaskFilesStore((s) => s.summary);
  const archiveError = useTaskFilesStore((s) => s.archiveError);
  const [mode, setMode] = useState<"tree" | "recent">("tree");
  const [previewPath, setPreviewPath] = useState<string | null>(null);

  useEffect(() => {
    void open(taskId);
    return () => useTaskFilesStore.getState().reset();
  }, [taskId, open]);

  const missing = summary?.missing ?? false;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-slate-500 dark:text-slate-400">
        任务工作区文件:命令输出、截图、上传与各意图产物;目录可整树打包为 zip。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm ${
            mode === "tree"
              ? "border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          }`}
          onClick={() => setMode("tree")}
        >
          <FolderTree className="h-4 w-4" />
          目录树
        </button>
        <button
          type="button"
          className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm ${
            mode === "recent"
              ? "border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          }`}
          onClick={() => setMode("recent")}
        >
          <History className="h-4 w-4" />
          最近文件
        </button>
        <span className="mr-auto text-sm text-slate-500 dark:text-slate-400">
          {summary ? `共 ${summary.total.toLocaleString()} 个文件 · ${formatBytes(summary.size)}` : ""}
        </span>
        <button
          type="button"
          disabled={missing}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => void downloadArchive()}
        >
          <Download className="h-4 w-4" />
          打包下载(zip)
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => void refresh()}
        >
          <RefreshCw className="h-4 w-4" />
          刷新
        </button>
      </div>

      {archiveError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {archiveError}
        </p>
      )}
      <TreeErrorBanner />
      {mode === "recent" && summary?.truncated && (
        <p className="text-xs text-slate-500 dark:text-slate-400">文件过多,最近列表最多展示 200 条(可打包下载完整内容)。</p>
      )}
      {missing && (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
          任务还没有产生工作区目录,推进任务后会自动创建。
        </p>
      )}

      <FileTree mode={mode} onOpenFile={setPreviewPath} />

      {previewPath && <FilePreview path={previewPath} onClose={() => setPreviewPath(null)} />}
    </div>
  );
}

/** 树加载错误(根目录/子目录失败);打包下载错误走 archiveError 单独行。 */
function TreeErrorBanner() {
  const error = useTaskFilesStore((s) => s.error);
  if (!error) return null;
  return (
    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
      {error}
    </p>
  );
}
