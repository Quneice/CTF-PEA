import { FileSliders } from 'lucide-react';
import DropdownMenu from '@/components/common/DropdownMenu';
import type { TaskTemplate } from '@/lib/types';

interface TemplateMenuProps {
  templates: TaskTemplate[];
  /** 选中模板后回填创建表单(上游语义:描述/目标/备注/分类/worker 数/拦截规则) */
  onApply: (template: TaskTemplate) => void;
}

/** 任务模板下拉:创建任务时一键填充表单(对照上游 TaskTemplateControls)。 */
export default function TemplateMenu({ templates, onApply }: TemplateMenuProps) {
  if (templates.length === 0) {
    return (
      <span
        className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-400 opacity-60 dark:border-slate-700 dark:text-slate-500"
        title="暂无模板(可在后端 /api/task-templates 创建)"
      >
        <FileSliders className="h-4 w-4" />
        选择模板
      </span>
    );
  }
  return (
    <DropdownMenu
      trigger={
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <FileSliders className="h-4 w-4" />
          选择模板
        </button>
      }
      items={templates.map((t) => ({
        key: String(t.id),
        label: t.name,
        onSelect: () => onApply(t),
      }))}
    />
  );
}
