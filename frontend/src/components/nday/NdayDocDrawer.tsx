import Drawer from '@/components/common/Drawer';
import { apiBase, getApiToken } from '@/lib/api';
import { renderMarkdown } from '@/lib/markdown';
import { ndayAssetResolver, type NdayDoc } from '@/lib/ndayTypes';

export default function NdayDocDrawer({
  doc,
  open,
  loading,
  error,
  onClose,
}: {
  doc: NdayDoc | null;
  open: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const resolveImage = doc ? ndayAssetResolver(doc.id, apiBase(), getApiToken()) : undefined;
  return (
    <Drawer open={open} onClose={onClose} title={doc?.title ?? 'Nday 文档'} width="48rem">
      {loading && !doc ? (
        <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>
      ) : error ? (
        <p className="text-sm text-rose-500">{error}</p>
      ) : doc ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2 text-xs">
            {doc.cve && <Chip label={doc.cve} tone="sky" />}
            {doc.vendor && <Chip label={doc.vendor} />}
            {doc.category && <Chip label={doc.category} />}
            <Chip label={doc.source === 'template' ? 'nuclei 模板' : '复现文档'} />
            {doc.tags
              .split(',')
              .filter(Boolean)
              .map((tag) => <Chip key={tag} label={tag} tone="amber" />)}
          </div>
          <p className="break-all font-mono text-xs text-slate-400 dark:text-slate-500">{doc.rel_path}</p>
          <div className="markdown-body text-sm leading-relaxed">
            {renderMarkdown(doc.body, { imgSrcResolver: resolveImage })}
          </div>
          {doc.related_files && doc.related_files.length > 0 && (
            <div className="border-t border-slate-200 pt-3 text-xs dark:border-slate-800">
              <p className="mb-1 font-medium text-slate-600 dark:text-slate-300">同目录关联文件</p>
              <ul className="list-inside list-disc space-y-1 font-mono text-slate-500 dark:text-slate-400">
                {doc.related_files.map((file) => (
                  <li key={file} className="break-all">{file}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : null}
    </Drawer>
  );
}

function Chip({ label, tone }: { label: string; tone?: 'sky' | 'amber' }) {
  const cls =
    tone === 'sky'
      ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
      : tone === 'amber'
        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
        : 'bg-slate-500/10 text-slate-600 dark:text-slate-300';
  return <span className={`rounded-full px-2 py-0.5 ${cls}`}>{label}</span>;
}
