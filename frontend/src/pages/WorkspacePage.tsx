import { useEffect, useRef, useState } from 'react';
import {
  Download,
  File as FileIcon,
  FileText,
  FolderPlus,
  Folder,
  HardDrive,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import ResizableTable from '@/components/common/ResizableTable';
import { formatBytes } from '@/lib/formatters';
import type { WorkspaceEntry } from '@/lib/types';
import { crumbsOf, useWorkspaceStore } from '@/stores/useWorkspaceStore';
import { useToastStore } from '@/stores/useToastStore';

// 工作空间文件管理页。对照 up:web/src/app/(main)/function/workspace/page.tsx(6997a46,395 行):
// - 面包屑(根目录起)+ 新建目录/上传/刷新;目录列表(服务端已按目录在前、名称排序)
// - 文本文件右侧抽屉 textarea 编辑保存;二进制/超大(>2MiB)只提示 + 下载
// - 上传 multipart(可多文件)、下载 attachment 流、删除文件/目录树(确认框)
// 桌面版:工作区根 = 后端数据目录(桌面安装位于系统应用数据目录,skills 解压在 skills/ 子目录);
// 页面只展示服务端回传的相对路径,不硬编码绝对路径。

export default function WorkspacePage() {
  const push = useToastStore((s) => s.push);
  const {
    path,
    entries,
    loading,
    error,
    file,
    content,
    dirty,
    saving,
    fileError,
    uploading,
    open,
    readFile,
    closeFile,
    setContent,
    saveFile,
    mkdir,
    remove,
    upload,
    download,
  } = useWorkspaceStore();

  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceEntry | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const crumbs = crumbsOf(path);

  const toastError = (fallback: string) => push(useWorkspaceStore.getState().error || fallback, 'error');

  const handleMkdir = () => {
    const name = mkdirName.trim();
    if (!name) return;
    void mkdir(name).then((ok) => {
      if (ok) {
        push('目录已创建', 'success');
        setMkdirOpen(false);
        setMkdirName('');
      } else toastError('新建目录失败');
    });
  };

  const handleDelete = () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    void remove(target.path).then((ok) => {
      if (ok) push(target.dir ? '目录已删除' : '文件已删除', 'success');
      else toastError('删除失败');
    });
  };

  const handleUpload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    void upload(Array.from(files)).then((n) => {
      if (files.length && uploadRef.current) uploadRef.current.value = '';
      if (n > 0) push(`已上传 ${n} 个文件`, 'success');
      else if (n === 0 && useWorkspaceStore.getState().error == null) push('没有文件被上传', 'info');
      else toastError('上传失败');
    });
  };

  const handleSaveFile = () => {
    void saveFile().then((ok) => {
      if (ok) push('文件已保存', 'success');
      else toastError('保存失败');
    });
  };

  const handleDownload = (p: string) => {
    void download(p).then(() => {
      const err = useWorkspaceStore.getState().error;
      if (err) push(err, 'error');
    });
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      {/* 头部:面包屑 + 操作 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          <HardDrive className="mr-1 h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
          {crumbs.map((c, i) => (
            <span key={c.path || 'root'} className="flex items-center gap-1">
              {i > 0 && <span className="text-slate-400 dark:text-slate-500">/</span>}
              <button
                type="button"
                onClick={() => void open(c.path)}
                className={`max-w-[160px] truncate rounded px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 ${
                  i === crumbs.length - 1
                    ? 'font-medium text-slate-800 dark:text-slate-100'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {c.name}
              </button>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMkdirOpen(true)}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <FolderPlus className="h-4 w-4" />
            新建目录
          </button>
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Upload className={`h-4 w-4 ${uploading ? 'animate-pulse' : ''}`} />
            上传
          </button>
          <button
            type="button"
            onClick={() => void open(path)}
            title="刷新"
            className="rounded-md p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <input
            ref={uploadRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => handleUpload(e.target.files)}
          />
        </div>
      </div>

      <p className="text-xs text-slate-400 dark:text-slate-500">
        工作空间为后端数据目录(桌面安装位于系统应用数据目录,skills 解压在 skills/ 子目录);此处仅展示相对路径。
      </p>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 目录列表 */}
      {entries.length === 0 && !loading ? (
        <EmptyState
          icon={Folder}
          title={error ? '目录加载失败' : '空目录'}
          hint={error ? error : '当前目录暂无内容;可上传文件或新建目录。'}
          action={
            <button
              type="button"
              onClick={() => uploadRef.current?.click()}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              上传文件
            </button>
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <ResizableTable tableId="workspace" className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">名称</th>
                <th className="w-28 px-4 py-2.5 text-right font-medium">大小</th>
                <th className="w-44 px-4 py-2.5 font-medium">修改时间</th>
                <th className="w-24 px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr
                  key={e.path}
                  className="border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40"
                >
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => (e.dir ? void open(e.path) : void readFile(e.path))}
                      className="flex items-center gap-2 text-left"
                    >
                      {e.dir ? (
                        <Folder className="h-4 w-4 shrink-0 text-sky-500" />
                      ) : (
                        <FileIcon className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                      )}
                      <span className="truncate font-mono text-slate-700 dark:text-slate-200" title={e.path}>
                        {e.name}
                      </span>
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500 dark:text-slate-400">
                    {e.dir ? '—' : formatBytes(e.size)}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                    {e.mtime ? new Date(e.mtime).toLocaleString('zh-CN', { hour12: false }) : '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      {!e.dir && (
                        <button
                          type="button"
                          title="下载"
                          onClick={() => handleDownload(e.path)}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        title="删除"
                        onClick={() => setDeleteTarget(e)}
                        className="rounded p-1.5 text-red-500 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {entries.length === 0 && loading && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400 dark:text-slate-500">
                    加载中…
                  </td>
                </tr>
              )}
            </tbody>
          </ResizableTable>
        </div>
      )}

      {/* 文件查看 / 编辑抽屉(标题取文件名,完整路径在正文展示) */}
      <Drawer
        open={file !== null}
        onClose={closeFile}
        title={file ? (file.path.split('/').pop() || file.path) : ''}
        width="42rem"
      >
        {file && (
          <div className="flex h-full flex-col gap-3">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="flex items-center gap-1.5 font-mono" title={file.path}>
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="shrink-0">{formatBytes(file.size)}</span>
            </div>

            {file.binary || file.tooLarge ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {file.tooLarge ? '文件超过 2 MiB,不适合在线编辑。' : '二进制文件,无法作为文本编辑。'}
                </p>
                <button
                  type="button"
                  onClick={() => handleDownload(file.path)}
                  className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                  下载文件
                </button>
              </div>
            ) : (
              <>
                {fileError && <p className="text-sm text-red-600 dark:text-red-400">{fileError}</p>}
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  spellCheck={false}
                  className="min-h-[50vh] flex-1 resize-none rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-relaxed outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
                />
                <div className="flex items-center justify-between border-t border-slate-200 pt-3 dark:border-slate-800">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {dirty ? '有未保存的修改' : '已与磁盘一致'}
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleDownload(file.path)}
                      className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <Download className="h-4 w-4" />
                      下载
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveFile}
                      disabled={!dirty || saving}
                      className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Save className="h-4 w-4" />
                      {saving ? '保存中…' : '保存'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </Drawer>

      {/* 新建目录 */}
      <Modal open={mkdirOpen} onClose={() => setMkdirOpen(false)} title="新建目录" width="24rem">
        <input
          autoFocus
          className="input"
          placeholder="目录名称(相对当前目录)"
          value={mkdirName}
          onChange={(e) => setMkdirName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleMkdir()}
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setMkdirOpen(false)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleMkdir}
            disabled={!mkdirName.trim()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            创建
          </button>
        </div>
      </Modal>

      {/* 删除确认 */}
      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget?.dir ? '删除目录' : '删除文件'}
        message={
          deleteTarget
            ? `确定删除${deleteTarget.dir ? '目录' : '文件'}「${deleteTarget.name}」吗?${
                deleteTarget.dir ? '目录内全部内容将一并删除。' : ''
              }`
            : ''
        }
        danger
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
