// components/notify/ChannelFields.tsx — 渠道配置字段的控件渲染(动态表单的"单字段"层)。
// 字段定义(CHANNEL_FIELDS)与解析/构造在 stores/notify/notifyFields.ts(数据),
// 这里只负责「按字段类型分派控件」与凭据掩码的展示规则:
// - 掩码字段输入框**不显示**掩码值本身,只显示一行「已保存」提示 —— 界面上只有
//   一个规则:框里有字就是用户填的,空框就是空值(填新值即覆盖,清空即清除)。
// - 哪些字段是凭据由 meta.kinds[].secret_keys 驱动(server notify.Channel.SecretKeys),
//   前端不硬编码渠道知识。
import { Check } from 'lucide-react';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import type { FieldDef } from '@/stores/notify/notifyFields';

/** asText 把任意配置值渲染成输入框可用的字符串(config 来自 JSON,可能是 number/boolean/null)。 */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  return String(v);
}

/** 掩码尾部(…尾6位)用于「已保存」提示;裸 "__masked__" 无提示。 */
function maskedTail(raw: string): string {
  return raw.startsWith('__masked__:') ? raw.slice('__masked__:'.length) : '';
}

interface ConfigFieldProps {
  def: FieldDef;
  value: unknown;
  isSecret: boolean;
  onChange: (v: unknown) => void;
}

/** ConfigField 按字段定义渲染对应的控件。 */
export default function ConfigField({ def, value, isSecret, onChange }: ConfigFieldProps) {
  const id = `n-cfg-${def.key}`;
  const raw = asText(value);
  const masked = isSecret && raw.startsWith('__masked__');

  if (def.kind === 'switch') {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <Switch checked={value === true} onChange={onChange} />
        {def.label}
        {def.help && <span className="text-xs text-slate-400 dark:text-slate-500">({def.help})</span>}
      </div>
    );
  }

  if (def.kind === 'select') {
    return (
      <div className="grid gap-1.5">
        <label htmlFor={id} className="text-xs text-slate-500 dark:text-slate-400">
          {def.label}
        </label>
        <Select value={raw || def.options?.[0]?.value || ''} options={def.options ?? []} onChange={onChange} />
      </div>
    );
  }

  function control() {
    if (def.kind === 'textarea' || def.kind === 'kv') {
      return (
        <textarea
          id={id}
          rows={def.kind === 'kv' ? 3 : 4}
          className="input resize-none font-mono text-xs"
          placeholder={def.placeholder}
          value={masked ? '' : raw}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    }
    if (def.kind === 'list') {
      return (
        <input
          id={id}
          className="input"
          placeholder={def.placeholder}
          value={Array.isArray(value) ? (value as string[]).join(', ') : raw}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    }
    return (
      <input
        id={id}
        className={`input ${def.kind === 'text' ? 'font-mono' : ''}`}
        type={def.kind === 'password' ? 'password' : def.kind === 'number' ? 'number' : 'text'}
        placeholder={def.placeholder}
        value={masked ? '' : raw}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  const hint = masked ? (
    <p className="flex items-center gap-1 text-xs text-slate-400 dark:text-slate-500">
      <Check className="h-3 w-3 text-emerald-500" />
      已保存{maskedTail(raw) ? `(尾号 ${maskedTail(raw)})` : ''};填写新值即覆盖,清空即不再使用
    </p>
  ) : (
    def.help && <p className="text-xs text-slate-400 dark:text-slate-500">{def.help}</p>
  );

  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs text-slate-500 dark:text-slate-400">
        {def.label}
      </label>
      {control()}
      {hint}
    </div>
  );
}

// ---- 过滤摘要(渠道卡片上的一行) ----

const SEVERITY_TEXT: Record<string, string> = { low: '低', medium: '中', high: '高', critical: '严重' };

/** FilterSummary 把过滤条件摘要成一行,让卡片不用展开就能看出这个渠道推什么。 */
export function FilterSummary({
  filter,
}: {
  filter: { minSeverity?: string; taskIds?: number[]; assetIds?: number[]; vulnclassInclude?: string[]; vulnclassExclude?: string[]; onStatusChange?: boolean };
}) {
  const parts: string[] = [];
  parts.push(filter.minSeverity ? `≥ ${SEVERITY_TEXT[filter.minSeverity] ?? filter.minSeverity}` : '全部级别');
  if ((filter.vulnclassInclude ?? []).length > 0) parts.push(`含:${filter.vulnclassInclude!.join(' / ')}`);
  if ((filter.vulnclassExclude ?? []).length > 0) parts.push(`排除:${filter.vulnclassExclude!.join(' / ')}`);
  if ((filter.taskIds ?? []).length > 0) parts.push(`任务 ${filter.taskIds!.join(',')}`);
  if ((filter.assetIds ?? []).length > 0) parts.push(`资产 ${filter.assetIds!.join(',')}`);
  if (filter.onStatusChange) parts.push('含状态变更');
  return (
    <p className="line-clamp-2 text-xs leading-relaxed text-slate-400 dark:text-slate-500" title={parts.join(' · ')}>
      {parts.join(' · ')}
    </p>
  );
}
