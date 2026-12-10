import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import Switch from '@/components/common/Switch';

interface SettingsCardProps {
  title: string;
  icon?: LucideIcon;
  description?: ReactNode;
  children: ReactNode;
}

/** 设置卡外壳(系统设置页各卡共用的标题/说明/内容容器)。 */
export default function SettingsCard({ title, icon: Icon, description, children }: SettingsCardProps) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-start gap-2">
        {Icon && <Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />}
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</h2>
          {description && <div className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{description}</div>}
        </div>
      </div>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

/** 开关行:左侧标签/说明,右侧 Switch。 */
export function SwitchRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-slate-700 dark:text-slate-200">{label}</p>
        {hint && <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
      </div>
      <Switch checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** 数字输入(紧凑布局;带保存按钮的组合由各卡自行拼)。 */
export function NumberField({
  label,
  hint,
  value,
  min,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  min?: number;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <label className="text-xs text-slate-500 dark:text-slate-400">
        {label}
        {hint && <span className="ml-1 text-slate-400 dark:text-slate-500">{hint}</span>}
      </label>
      <input className="input" type="number" min={min} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
