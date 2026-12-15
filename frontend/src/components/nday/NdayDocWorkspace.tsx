import { BookOpen, X } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import { apiBase, getApiToken } from '@/lib/api';
import { renderMarkdown } from '@/lib/markdown';
import { ndayAssetResolver, type NdayDoc, type NdayGeneration } from '@/lib/ndayTypes';

export default function NdayDocWorkspace({
  doc,
  loading,
  error,
  generation,
  generationError,
  generating,
  onGenerate,
  onOpenPoc,
  onClose,
}: {
  doc: NdayDoc | null;
  loading: boolean;
  error: string | null;
  generation?: NdayGeneration | null;
  generationError?: string | null;
  generating?: boolean;
  onGenerate?: (docId: number) => void;
  onOpenPoc?: (pocId: number) => void;
  onClose: () => void;
}) {
  const resolveImage = doc ? ndayAssetResolver(doc.id, apiBase(), getApiToken()) : undefined;
  const pocCount = doc?.poc_count ?? 0;
  const generationActive = generation?.status === 'queued' || generation?.status === 'running';
  const generationHasPoc = Boolean(generation?.poc_id || generation?.nuclei_poc_id);
  const hasGeneratedPoc = pocCount > 0 || generationHasPoc;
  const generateBusy = Boolean(generating) || generationActive;
  const generateDisabled = generateBusy || hasGeneratedPoc;
  return (
    <section className="flex min-h-[24rem] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:min-h-0">
      <header className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-slate-700 dark:text-slate-200">
          {doc?.title ?? '漏洞文档'}
        </h2>
        {doc && (
          <button
            type="button"
            aria-label="关闭文档"
            title="关闭文档"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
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

            <section className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">AI 生成 POC</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    先判断文档是否具备请求/payload/可检测特征；具备才生成 Python POC
                  </p>
                </div>
                <button
                  type="button"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
                  disabled={generateDisabled}
                  onClick={() => onGenerate?.(doc.id)}
                >
                  {generateBusy ? 'AI 判断中…' : hasGeneratedPoc ? '已生成 POC' : 'AI 生成 POC'}
                </button>
              </div>
              {hasGeneratedPoc && (
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  {pocCount > 0 ? `该文档已有 ${pocCount} 个 POC` : '该文档已生成 POC'}
                  ；如需重新生成，请先在 POC 库删除现有 POC。
                </p>
              )}
              {generationError && <p className="mt-2 text-xs text-rose-500">{generationError}</p>}
              {generation && <GenerationStatus generation={generation} onOpenPoc={onOpenPoc} />}
            </section>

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
        ) : (
          <EmptyState
            icon={BookOpen}
            title="从左侧选择一篇漏洞文档"
            hint="按分类 → 厂商展开，或直接搜索 CVE / 产品关键词。"
          />
        )}
      </div>
    </section>
  );
}

function GenerationStatus({
  generation,
  onOpenPoc,
}: {
  generation: NdayGeneration;
  onOpenPoc?: (pocId: number) => void;
}) {
  if (generation.status === 'queued' || generation.status === 'running') {
    return <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">AI 正在判断文档是否具备生成条件…</p>;
  }
  if (generation.status === 'ineligible') {
    const missing = parseMissing(generation.missing);
    return (
      <div className="mt-2 text-xs text-amber-700 dark:text-amber-300">
        <p>不满足生成条件：{generation.reason || '文档信息不足'}</p>
        {missing.length > 0 && (
          <ul className="mt-1 list-inside list-disc">
            {missing.map((item) => <li key={item}>{item}</li>)}
          </ul>
        )}
      </div>
    );
  }
  if (generation.status === 'failed') {
    return <p className="mt-2 text-xs text-rose-500">{generation.error || '生成失败'}</p>;
  }
  if (generation.status === 'invalid' && !generation.poc_id && !generation.nuclei_poc_id) {
    return (
      <p className="mt-2 text-xs text-rose-500">
        {generation.error || generation.reason || '已生成，但静态校验未通过，且未保存 POC'}
      </p>
    );
  }
  if ((generation.status === 'eligible' || generation.status === 'invalid') &&
    (generation.poc_id || generation.nuclei_poc_id)) {
    const hasBoth = Boolean(generation.poc_id && generation.nuclei_poc_id);
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className={generation.status === 'eligible' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
          {generation.status === 'eligible'
            ? `已生成 POC${hasBoth ? '（Python + Nuclei）' : ''}并通过静态校验`
            : `已生成 POC${hasBoth ? '（Python + Nuclei）' : ''}，但静态校验未通过`}
        </span>
        {generation.poc_id && (
          <button
            type="button"
            className="rounded-md border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={() => onOpenPoc?.(generation.poc_id!)}
          >
            {hasBoth ? '查看 Python POC' : '查看 POC'}
          </button>
        )}
        {generation.nuclei_poc_id && (
          <button
            type="button"
            className="rounded-md border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={() => onOpenPoc?.(generation.nuclei_poc_id!)}
          >
            查看 Nuclei POC
          </button>
        )}
      </div>
    );
  }
  return null;
}

function parseMissing(raw: string): string[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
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
