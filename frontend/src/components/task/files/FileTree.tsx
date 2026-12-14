// components/task/files/FileTree.tsx — 任务文件树 / 最近文件列表。
// 语义对照 up:web/src/app/(main)/function/tasks/detail/_tabs/files-tab.tsx(6997a46):
// - tree 模式:listings + expanded 展平为带缩进行;目录点击展开/收起(懒加载子目录)
// - recent 模式:/files/all 最近 200 条平铺(展示完整相对路径)
// - 意图目录(i{id}/)回填意图标题/状态;symlink 不可点;目录下载走 zip 打包
import { ChevronDown, ChevronRight, Download, Eye, File as FileIcon, FolderClosed, FolderOpen } from "lucide-react";
import { useTaskFilesStore, type TaskFileEntry } from "../../../stores/useTaskFilesStore";
import { formatBytes } from "../../../lib/formatters";
import ResizableTable from "../../common/ResizableTable";

interface FileTreeProps {
  mode: "tree" | "recent";
  onOpenFile: (path: string) => void;
}

function fmtTime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 意图目录/普通目录/上传等固定目录的显示名(对照上游 name())。 */
function displayName(entry: TaskFileEntry): string {
  if (entry.intentId) return `意图 #${entry.intentId}${entry.intentTitle ? ` · ${entry.intentTitle}` : ""}`;
  return entry.name;
}

export default function FileTree({ mode, onOpenFile }: FileTreeProps) {
  const listings = useTaskFilesStore((s) => s.listings);
  const expanded = useTaskFilesStore((s) => s.expanded);
  const recent = useTaskFilesStore((s) => s.recent);
  const loading = useTaskFilesStore((s) => s.loading);
  const toggleDir = useTaskFilesStore((s) => s.toggleDir);
  const downloadFile = useTaskFilesStore((s) => s.downloadFile);
  const downloadArchive = useTaskFilesStore((s) => s.downloadArchive);

  // 展平:根('',深度 0)起,展开的目录递归下钻
  const rows: { entry: TaskFileEntry; depth: number }[] = [];
  if (mode === "tree") {
    const append = (path: string, depth: number) => {
      for (const entry of listings[path] ?? []) {
        rows.push({ entry, depth });
        if (entry.dir && expanded.includes(entry.path)) append(entry.path, depth + 1);
      }
    };
    append("", 0);
  } else {
    for (const entry of recent) rows.push({ entry, depth: 0 });
  }

  if (rows.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
        {loading ? "加载中…" : mode === "tree" ? "任务还没有产生文件。" : "暂无最近文件。"}
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
      <ResizableTable
        tableId="task-files"
        className="w-full min-w-[48rem] border-collapse text-left text-sm"
      >
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400">
            <th className="px-3 py-2 font-medium">名称</th>
            <th className="w-28 px-3 py-2 font-medium">大小</th>
            <th className="w-44 px-3 py-2 font-medium">修改时间</th>
            <th className="w-24 px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ entry, depth }) => (
            <tr key={entry.path} className="border-b border-slate-100 last:border-b-0 dark:border-slate-800">
              <td className="px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 20 }}>
                  {entry.dir ? (
                    <button
                      type="button"
                      disabled={entry.symlink}
                      aria-expanded={expanded.includes(entry.path)}
                      className="flex min-w-0 items-center gap-1.5 text-left hover:text-emerald-600 disabled:opacity-50 dark:hover:text-emerald-400"
                      onClick={() => toggleDir(entry.path)}
                    >
                      {expanded.includes(entry.path) ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                      {expanded.includes(entry.path) ? (
                        <FolderOpen className="h-4 w-4 shrink-0 text-emerald-500 dark:text-emerald-400" />
                      ) : (
                        <FolderClosed className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                      )}
                      <span className="truncate" title={entry.path}>
                        {mode === "recent" ? entry.path : displayName(entry)}
                      </span>
                    </button>
                  ) : (
                    <>
                      <FileIcon className="ml-5 h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                      <button
                        type="button"
                        disabled={entry.symlink}
                        className="min-w-0 truncate text-left hover:text-emerald-600 disabled:opacity-50 dark:hover:text-emerald-400"
                        title={entry.path}
                        onClick={() => onOpenFile(entry.path)}
                      >
                        {mode === "recent" ? entry.path : displayName(entry)}
                      </button>
                    </>
                  )}
                  {entry.symlink && <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">符号链接</span>}
                  {entry.intentState && (
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {entry.intentState}
                    </span>
                  )}
                </div>
              </td>
              <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">
                {entry.dir || entry.symlink ? "—" : formatBytes(entry.size)}
              </td>
              <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">{fmtTime(entry.mtime)}</td>
              <td className="px-3 py-1.5">
                <div className="flex items-center gap-1">
                  {!entry.symlink && (
                    <button
                      type="button"
                      aria-label={entry.dir ? `打包下载 ${entry.path}` : `下载 ${entry.path}`}
                      title={entry.dir ? "打包下载(zip)" : "下载"}
                      className="rounded-md border border-slate-300 p-1 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                      onClick={() => (entry.dir ? void downloadArchive(entry.path) : void downloadFile(entry.path))}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {!entry.dir && !entry.symlink && (
                    <button
                      type="button"
                      aria-label={`预览 ${entry.path}`}
                      title="预览"
                      className="rounded-md border border-slate-300 p-1 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                      onClick={() => onOpenFile(entry.path)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </ResizableTable>
    </div>
  );
}
