const CONFIDENCE: Record<string, { label: string; tone: string; hint: string }> = {
  confirmed: {
    label: '已确认',
    tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    hint: '已在本次运行中独立复现',
  },
  likely: {
    label: '高置信',
    tone: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
    hint: '强证据，但尚未独立复现',
  },
  suspected: {
    label: '疑似',
    tone: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
    hint: '仅报错/迹象/推断，需进一步验证',
  },
};

const EVIDENCE: Record<string, string> = {
  output: '回显',
  time: '时间差',
  oob: '带外',
  error: '报错',
  other: '其他',
};

/** 漏洞证据强度徽标：置信度 + 证据形式。 */
export default function ConfidenceBadge({
  confidence,
  evidenceType,
}: {
  confidence?: string;
  evidenceType?: string;
}) {
  if (!confidence && (!evidenceType || evidenceType === 'unknown')) return null;
  const c = CONFIDENCE[confidence ?? 'suspected'] ?? CONFIDENCE.suspected;
  const evidence = evidenceType && evidenceType !== 'unknown' ? EVIDENCE[evidenceType] ?? evidenceType : '';
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${c.tone}`}
      title={`证据强度：${c.hint}${evidence ? `；证据形式：${evidence}` : ''}`}
    >
      {c.label}
      {evidence ? ` · ${evidence}` : ''}
    </span>
  );
}
