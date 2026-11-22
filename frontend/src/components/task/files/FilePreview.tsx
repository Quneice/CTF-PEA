// components/task/files/FilePreview.tsx — 文件预览弹层。
// 语义对照 up:web/src/app/(main)/function/tasks/detail/_tabs/files-tab.tsx 预览 Dialog(6997a46):
// - 文本:GET /api/tasks/{id}/files/read?path=(writeTextFile JSON)→ CodeBlock 展示
// - 图片:GET /api/tasks/{id}/files/preview?path= 内联(img src 走 ?token= 鉴权)
// - 二进制/过大:提示改为下载;下载走 store.downloadFile(apiDownload blob)
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { useTaskFilesStore } from "../../../stores/useTaskFilesStore";
import CodeBlock from "../../common/CodeBlock";
import Modal from "../../common/Modal";

/** server preview 端点只接受这些光栅格式(415=非图片)。 */
export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(path);
}

interface FilePreviewProps {
  path: string;
  onClose: () => void;
}

export default function FilePreview({ path, onClose }: FilePreviewProps) {
  const file = useTaskFilesStore((s) => s.file);
  const fileLoading = useTaskFilesStore((s) => s.fileLoading);
  const fileError = useTaskFilesStore((s) => s.fileError);
  const readFile = useTaskFilesStore((s) => s.readFile);
  const previewUrl = useTaskFilesStore((s) => s.previewUrl);
  const downloadFile = useTaskFilesStore((s) => s.downloadFile);

  const image = isImagePath(path);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
    if (!image) void readFile(path);
  }, [path, image, readFile]);

  const showBinary = !image && file != null && (file.binary || file.tooLarge);
  const showText = !image && file != null && !file.binary && !file.tooLarge && file.content != null;

  return (
    <Modal open onClose={onClose} title={path} width="48rem">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {image ? "图片预览" : file ? `${file.size.toLocaleString()} 字节` : "读取中…"}
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            onClick={() => void downloadFile(path)}
          >
            <Download className="h-3.5 w-3.5" />
            下载
          </button>
        </div>

        {fileError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
            {fileError}
          </p>
        )}

        {image && !imageFailed ? (
          <img
            src={previewUrl(path)}
            alt={path}
            className="mx-auto max-h-[60vh] object-contain"
            onError={() => setImageFailed(true)}
          />
        ) : null}
        {image && imageFailed && (
          <p className="text-sm text-slate-500 dark:text-slate-400">图片加载失败:仅支持 png/jpg/jpeg/webp/gif。</p>
        )}

        {fileLoading && !image && <div className="h-48 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />}

        {showBinary && (
          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
            {file?.tooLarge ? "文件过大,请下载后查看。" : "二进制文件不支持文本预览,请下载后查看。"}
          </p>
        )}

        {showText && <CodeBlock code={file?.content ?? ""} language="text" maxHeight="32rem" />}
      </div>
    </Modal>
  );
}
