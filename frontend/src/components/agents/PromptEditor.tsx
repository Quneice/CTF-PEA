import { useState } from 'react';
import { Eye, RotateCcw, Save } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import Tooltip from '@/components/common/Tooltip';
import { useAgentsStore } from '@/stores/useAgentsStore';
import type { PromptVersion } from '@/stores/useAgentsStore';
import { useToastStore } from '@/stores/useToastStore';

// 提示词分区(编辑器页签一):变量注入 chips + textarea 编辑 + 渲染预览 + 版本历史。
// 对照上游 agent-editor.tsx prompt 页签(6997a46):点变量 chip 追加 {{.Var}},
// 预览走 POST /agents/{key}/prompt/preview(服务端渲染,错误在 body.error);
// 版本历史 GET 详情随 versions 返回,支持查看版本内容并填回草稿。
// 桌面版:prompt 用 textarea(非 CodeMirror,与上游一致);预览以弹窗承载。

function formatTs(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function PromptEditor() {
  const push = useToastStore((s) => s.push);
  const {
    detail,
    promptDraft,
    preview,
    previewing,
    sectionBusy,
    error,
    setPromptDraft,
    savePrompt,
    resetPrompt,
    previewPrompt,
    clearPreview,
  } = useAgentsStore();
  // 关闭后不再被在途响应重新弹开;下一次点预览时复位
  const [previewDismissed, setPreviewDismissed] = useState(false);
  const previewOpen = !previewDismissed && (preview != null || previewing);
  // 版本「填回」会覆盖未保存草稿,草稿非空时先确认
  const [fillCandidate, setFillCandidate] = useState<PromptVersion | null>(null);

  if (!detail) return null;
  const saving = sectionBusy === 'prompt';
  // 恢复默认仅内置 agent 有内置提示词可恢复(自定义 agent 服务端 400)
  const resetting = detail.agent.builtin && sectionBusy === 'promptReset';

  const handleSave = () => {
    void savePrompt().then((ok) => {
      push(ok ? '提示词已保存' : useAgentsStore.getState().error || '保存失败', ok ? 'success' : 'error');
    });
  };

  const handleReset = () => {
    void resetPrompt().then((ok) => {
      push(ok ? '已恢复内置默认' : useAgentsStore.getState().error || '恢复默认失败', ok ? 'success' : 'error');
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 变量目录:点击追加 {{.Var}},悬浮显示说明与示例 */}
      <div>
        <p className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">可用变量(点击插入)</p>
        <div className="flex flex-wrap gap-2">
          {detail.variables.map((v) => (
            <Tooltip key={v.name} label={`${v.description}${v.example ? ` · 例:${v.example}` : ''}`}>
              <button
                type="button"
                onClick={() => setPromptDraft(`${promptDraft}{{.${v.name}}}`)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs hover:bg-emerald-500/10 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-emerald-500/20"
              >
                {`{{.${v.name}}}`}
                <span className="rounded bg-slate-200 px-1 py-0 text-[10px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                  {v.source}
                </span>
              </button>
            </Tooltip>
          ))}
          {detail.variables.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">该 agent 暂无变量目录</span>}
        </div>
      </div>

      <textarea
        className="input min-h-72 font-mono text-xs leading-5"
        rows={16}
        value={promptDraft}
        placeholder="输入主提示词模板,使用 {{.Var}} 引用变量"
        onChange={(e) => setPromptDraft(e.target.value)}
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setPreviewDismissed(false);
            void previewPrompt();
          }}
          disabled={previewing}
          className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Eye className="h-4 w-4" /> {previewing ? '渲染中…' : '预览'}
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Save className="h-4 w-4" /> {saving ? '保存中…' : '保存提示词'}
        </button>
        {detail.agent.builtin && (
          <button
            type="button"
            onClick={handleReset}
            disabled={resetting}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-4 w-4" /> 恢复默认
          </button>
        )}
        {error && sectionBusy == null && <span className="self-center text-sm text-red-500">{error}</span>}
      </div>

      <p className="text-xs text-slate-500 dark:text-slate-400">
        预览按变量示例值注入渲染,保存后对该 agent 的后续运行生效;恢复默认仅内置 agent 可用。
      </p>

      {/* 版本历史 */}
      <div>
        <p className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">版本历史</p>
        <ul className="flex flex-col gap-1">
          {detail.versions.map((ver, i) => (
            <li
              key={ver.version}
              className="flex items-center gap-2 rounded-md px-1 py-0.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
            >
              <span className="shrink-0 font-mono">v{ver.version}</span>
              {i === 0 && (
                <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0 text-[10px] text-emerald-600 dark:text-emerald-400">
                  当前
                </span>
              )}
              <span className="flex-1 truncate text-slate-500 dark:text-slate-400">{ver.note || '(无备注)'}</span>
              {ver.createdAt && (
                <span className="shrink-0 tabular-nums text-slate-400 dark:text-slate-500">{formatTs(ver.createdAt)}</span>
              )}
              <button
                type="button"
                title="将该版本填入编辑框(草稿非空时需确认)"
                onClick={() => {
                  if (promptDraft.trim()) setFillCandidate(ver);
                  else setPromptDraft(ver.template);
                }}
                className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <Eye className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
          {detail.versions.length === 0 && (
            <li className="text-xs text-slate-400 dark:text-slate-500">暂无历史版本</li>
          )}
        </ul>
      </div>
      {detail.versions.length > 0 && (
        <p className="text-xs text-slate-400 dark:text-slate-500">点击版本行右侧的图标可将该版本文本填回编辑框。</p>
      )}

      {/* 渲染预览弹窗(变量注入后的最终 prompt) */}
      <Modal
        open={previewOpen}
        onClose={() => {
          setPreviewDismissed(true);
          clearPreview();
        }}
        title="提示词预览(变量注入后)"
        width="42rem"
      >
        {previewing && <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">渲染中…</p>}
        {!previewing && preview?.error && <p className="text-sm text-red-500">{preview.error}</p>}
        {!previewing && preview && !preview.error && (
          <div className="markdown-body max-h-[55vh] overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/60">
            {renderMarkdown(preview.rendered)}
          </div>
        )}
        {!previewing && preview && !preview.error && preview.rendered === '' && (
          <EmptyState title="渲染结果为空" hint="模板内容为空或未产出任何文本" />
        )}
      </Modal>

      {/* 填回历史版本确认(覆盖未保存草稿属破坏性操作) */}
      <ConfirmDialog
        open={fillCandidate != null}
        title="填回历史版本"
        message={`当前编辑框有未保存修改,填回 v${fillCandidate?.version ?? ''} 将覆盖草稿(可先保存或复制留底)。确认覆盖?`}
        onConfirm={() => {
          if (fillCandidate) setPromptDraft(fillCandidate.template);
          setFillCandidate(null);
        }}
        onCancel={() => setFillCandidate(null)}
      />
    </div>
  );
}
