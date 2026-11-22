import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Save } from 'lucide-react';
import { parseScopeText, type ScopeRule } from '@/lib/companyScope';

// components/asset/ScopeTextEditor.tsx — 范围文本编辑器(任务 assets tab 与 T17 资产库共用)。
// 台账 Ruling-1:本组件是 Task 10 产出,服务 assets tab 与 T17 资产库;
// overview 的 ScopeCard 不回填替换(T6 自实现的批量导入保持原样)。
// 解析用 lib/companyScope.parseScopeText:每行自动归类(域名/IP/网段/ICP/关键词),
// 桌面版不做字符集级合法性校验(校验由后端写入时把守),因此编辑期提示的是
// 「可疑行」(将被归为关键词的行),真正的逐行成败在保存后由 onSave 结果回报。

export interface ScopeSaveFailure {
  /** 1 起的编辑框行号 */
  line: number;
  value: string;
  reason: string;
}

export interface ScopeSaveResult {
  added: number;
  failed: ScopeSaveFailure[];
}

interface ScopeTextEditorProps {
  /** 受控文本(父组件保存成功后置空即可清空编辑框) */
  value: string;
  /** 保存:入参为解析后的规则;返回逐行成败供回报 */
  onSave: (rules: ScopeRule[]) => Promise<ScopeSaveResult>;
  /** 保存按钮文案;缺省「批量导入」 */
  saveLabel?: string;
  /**
   * 允许 0 条规则保存(T17 审查加性扩展,缺省 false 向后兼容任务域行为):
   * 公司域上游允许空 scope 建公司、覆盖模式删光规则 = 清空全部;
   * 传 true 时空文本不再禁用保存,onSave 收到 []。
   */
  allowEmpty?: boolean;
}

const KIND_LABEL: Record<string, string> = {
  domain: '域名',
  ip: 'IP',
  cidr: '网段',
  icp: 'ICP',
  keyword: '关键词',
};

/** 范围文本编辑器:textarea + 行归类预览 + 可疑行提示 + 保存后逐行成败回报。 */
export default function ScopeTextEditor({ value, onSave, saveLabel = '批量导入', allowEmpty = false }: ScopeTextEditorProps) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ScopeSaveResult | null>(null);
  // 父组件改 value(如保存成功后清空)时同步草稿
  useEffect(() => {
    setDraft(value);
    setResult(null);
  }, [value]);

  const rules = useMemo(() => parseScopeText(draft), [draft]);

  /** 按归类统计行数(域名行会以 root_domain 落库) */
  const kindCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rule of rules) counts.set(rule.kind, (counts.get(rule.kind) ?? 0) + 1);
    return counts;
  }, [rules]);

  /** 可疑行:既不像域名也不像 IP/网段/ICP,将被归为关键词(逐行重解析拿原始行号) */
  const suspectLines = useMemo(() => {
    const out: Array<{ line: number; value: string }> = [];
    for (const [i, raw] of draft.split(/\r?\n/).entries()) {
      const lineValue = raw.trim();
      if (!lineValue) continue;
      const parsed = parseScopeText(lineValue);
      if (parsed.length === 1 && parsed[0].kind === 'keyword') out.push({ line: i + 1, value: lineValue });
    }
    return out;
  }, [draft]);

  const save = async () => {
    if (saving || (!allowEmpty && rules.length === 0)) return;
    setSaving(true);
    setResult(null);
    try {
      setResult(await onSave(rules));
    } catch (e) {
      // onSave 实现方意外抛错(违反逐行失败契约)也转为失败行回报,避免 unhandled rejection
      const firstLine = draft.trim().split(/\r?\n/)[0] ?? '';
      setResult({
        added: 0,
        failed: [{ line: 1, value: firstLine, reason: e instanceof Error ? e.message : '保存失败' }],
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <textarea
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setResult(null);
        }}
        rows={8}
        aria-label="范围规则文本"
        placeholder={'每行一条,自动归类:\nexample.com → 域名(根域)\n10.0.0.0/24 → 网段\n203.0.113.10 → IP\n京ICP备… → ICP\n普通词 → 关键词'}
        className="input min-h-40 w-full resize-y font-mono text-sm"
      />

      {rules.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <span>共 {rules.length} 条规则:</span>
          {[...kindCounts.entries()].map(([kind, count]) => (
            <span
              key={kind}
              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono tabular-nums text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >
              {KIND_LABEL[kind] ?? kind} {count}
            </span>
          ))}
        </div>
      )}

      {suspectLines.length > 0 && (
        <div
          role="note"
          className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-400"
        >
          {suspectLines.slice(0, 5).map((item) => (
            <p key={item.line} className="font-mono">
              <AlertTriangle className="mr-1 inline h-3 w-3" />
              第 {item.line} 行「{item.value}」不含域名/IP 形态,将按关键词保存
            </p>
          ))}
          {suspectLines.length > 5 && <p>另有 {suspectLines.length - 5} 行将被归为关键词。</p>}
        </div>
      )}

      {result && (
        <div className="space-y-1 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
          <p className={result.failed.length === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-300'}>
            <CheckCircle2 className="mr-1 inline h-3 w-3" />
            保存完成:成功 {result.added} 条
            {result.failed.length > 0 ? `,失败 ${result.failed.length} 条` : ''}
          </p>
          {result.failed.slice(0, 8).map((f) => (
            <p key={`${f.line}-${f.value}`} className="font-mono text-red-600 dark:text-red-400">
              第 {f.line} 行「{f.value}」:{f.reason}
            </p>
          ))}
          {result.failed.length > 8 && <p className="text-red-600 dark:text-red-400">另有 {result.failed.length - 8} 条失败未展示。</p>}
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || (!allowEmpty && rules.length === 0)}
          className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? '保存中…' : `${saveLabel}${rules.length > 0 ? ` ${rules.length} 条` : ''}`}
        </button>
        <span className="text-xs text-slate-400 dark:text-slate-500">逐条写入,失败的行会逐行提示,不中断整批。</span>
      </div>
    </div>
  );
}
