import { AlertTriangle, Save } from 'lucide-react';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useToastStore } from '@/stores/useToastStore';

// 技能文件编辑器(对照 up:…/skills/page.tsx 右侧文件态):
// - 头部:技能名 / 文件相对路径 + 保存按钮(dirty 才可点)
// - 正文:textarea(monospace;Markdown 与脚本统一文本编辑)
// 保存成功/失败走全局 toast;错误文案(读取失败等)在头部下方展示。

export default function SkillFileEditor() {
  const selectedSkill = useSkillsStore((s) => s.selectedSkill);
  const selectedPath = useSkillsStore((s) => s.selectedPath);
  const fileContent = useSkillsStore((s) => s.fileContent);
  const fileLoading = useSkillsStore((s) => s.fileLoading);
  const fileError = useSkillsStore((s) => s.fileError);
  const dirty = useSkillsStore((s) => s.dirty);
  const saving = useSkillsStore((s) => s.saving);
  const setFileContent = useSkillsStore((s) => s.setFileContent);
  const saveFile = useSkillsStore((s) => s.saveFile);
  const push = useToastStore((s) => s.push);

  if (!selectedSkill || !selectedPath) return null;

  const handleSave = () => {
    void saveFile().then((ok) => {
      if (ok) push('文件已保存', 'success');
      else push(useSkillsStore.getState().error || '保存失败', 'error');
    });
  };

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span className="font-medium text-slate-700 dark:text-slate-200">{selectedSkill}</span>
        <span>/</span>
        <span className="truncate font-mono" title={selectedPath}>
          {selectedPath}
        </span>
        {dirty && (
          <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            未保存
          </span>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          className="ml-auto flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? '保存中…' : '保存'}
        </button>
      </div>

      {fileError && (
        <p className="flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-400">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {fileError}
        </p>
      )}

      {fileLoading ? (
        <p className="text-xs text-slate-400 dark:text-slate-500">读取中…</p>
      ) : (
        <textarea
          value={fileContent}
          onChange={(e) => setFileContent(e.target.value)}
          spellCheck={false}
          placeholder="Markdown / 脚本内容…"
          className="min-h-[50vh] flex-1 resize-none rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-relaxed outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
        />
      )}
    </div>
  );
}
