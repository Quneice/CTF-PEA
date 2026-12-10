import { useEffect, useRef, useState } from 'react';
import { Loader2, Paperclip } from 'lucide-react';
import Select from '@/components/common/Select';
import TemplateMenu from '@/components/task/TemplateMenu';
import { apiBase, getApiToken } from '@/lib/api';
import { formatBytes } from '@/lib/formatters';
import type { ChatAttachment, TaskTemplate } from '@/lib/types';
import { useToastStore } from '@/stores/useToastStore';
import { useTasksStore } from '@/stores/useTasksStore';

// 建任务向导:Phase 1 内联 Modal 行为保留(字段/占位/提交),Task 3 增补
// 模板填充 / 分类选择 / worker 数 / 附件暂存上传(scope=staging,绝对路径写进描述)。

/** 上游 UPLOAD_MARKER:描述中标注上传文件清单块的固定标题。 */
const UPLOAD_MARKER = '【上传文件（绝对路径）】';

/** 把新上传文件的绝对路径折叠进描述(首次加标题块,后续在同一块下追加)。 */
export function appendUploads(desc: string, atts: ChatAttachment[]): string {
  const bullets = atts.map((a) => `- ${a.abs ?? a.path}（${formatBytes(a.size)}）`).join('\n');
  if (desc.includes(UPLOAD_MARKER)) {
    return `${desc.replace(/\s*$/, '')}\n${bullets}\n`;
  }
  const head = desc.trim() ? `${desc.replace(/\s*$/, '')}\n\n` : '';
  return `${head}${UPLOAD_MARKER} worker 可用 Read/Bash 按路径打开：\n${bullets}\n`;
}

/** 暂存上传:multipart 到 /api/chat/upload?scope=staging&id=<draftId>,返回含 abs 绝对路径。 */
export async function uploadStaging(draftId: string, files: File[]): Promise<ChatAttachment[]> {
  const fd = new FormData();
  for (const f of files) fd.append('file', f);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(
    `${apiBase()}/api/chat/upload?scope=staging&id=${encodeURIComponent(draftId)}`,
    { method: 'POST', headers, body: fd },
  );
  if (!res.ok) throw new Error(`上传失败（HTTP ${res.status}）`);
  const body = (await res.json()) as { attachments?: ChatAttachment[] };
  return body.attachments ?? [];
}

function newDraftId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

interface CreateTaskWizardProps {
  onClose: () => void;
}

export default function CreateTaskWizard({ onClose }: CreateTaskWizardProps) {
  const createTask = useTasksStore((s) => s.createTask);
  const storeError = useTasksStore((s) => s.error);
  const categories = useTasksStore((s) => s.categories);
  const loadCategories = useTasksStore((s) => s.loadCategories);
  const templates = useTasksStore((s) => s.templates);
  const loadTemplates = useTasksStore((s) => s.loadTemplates);
  const push = useToastStore((s) => s.push);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [goal, setGoal] = useState('');
  const [seedFirstIntent, setSeedFirstIntent] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [workerCount, setWorkerCount] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadCount, setUploadCount] = useState(0);
  const draftIdRef = useRef<string>('');

  useEffect(() => {
    void loadCategories();
    void loadTemplates();
  }, [loadCategories, loadTemplates]);

  const applyTemplate = (t: TaskTemplate) => {
    setDescription(t.description);
    setGoal(t.goal);
    setCategoryId(t.categoryId != null ? String(t.categoryId) : '');
    setWorkerCount(t.workerCount ? String(t.workerCount) : '');
    push(`已套用模板「${t.name}」`, 'success');
  };

  const pickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (!draftIdRef.current) draftIdRef.current = newDraftId();
    setUploading(true);
    try {
      const atts = await uploadStaging(draftIdRef.current, Array.from(files));
      setDescription((prev) => appendUploads(prev, atts));
      setUploadCount((n) => n + atts.length);
    } catch (e) {
      push(e instanceof Error ? e.message : '上传失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    const ok = await createTask({
      name,
      description,
      goal,
      seedFirstIntent,
      categoryId: categoryId ? Number(categoryId) : null,
      workerCount: workerCount ? Number(workerCount) : undefined,
    });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-auto rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">新建渗透测试任务</h2>
          <TemplateMenu templates={templates} onApply={applyTemplate} />
        </div>
        <Field label="任务名称(可空)">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="input"
            placeholder="未命名任务"
          />
        </Field>
        <Field label="任务描述(目标环境/背景)">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="input min-h-[72px]"
            placeholder="例如:对 10.0.0.0/24 网段授权测试…"
          />
        </Field>
        <Field label="附件(可选,暂存后路径写入描述)">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
            {uploadCount > 0 ? `已上传 ${uploadCount} 个文件` : '上传附件'}
            <input
              type="file"
              multiple
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                void pickFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </Field>
        <Field label="任务目标">
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            className="input min-h-[60px]"
            placeholder="例如:获取内网域控权限"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="分类(可选)">
            <Select
              value={categoryId}
              placeholder="不归类"
              onChange={setCategoryId}
              options={categories.map((c) => ({ value: String(c.id), label: c.name }))}
            />
          </Field>
          <Field label="Worker 数(可选)">
            <input
              type="number"
              min={1}
              max={50}
              value={workerCount}
              onChange={(e) => setWorkerCount(e.target.value)}
              className="input"
              placeholder="用全局默认"
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={seedFirstIntent}
            onChange={(e) => setSeedFirstIntent(e.target.checked)}
            className="accent-emerald-600"
          />
          创建后立即下发种子意图(跳过首轮规划,CTF 常用)
        </label>
        {storeError && <p className="text-sm text-red-500">{storeError}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            取消
          </button>
          <button
            type="submit"
            disabled={busy || uploading}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            创建
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-sm text-slate-600 dark:text-slate-300">{label}</label>
      {children}
    </div>
  );
}
