// 严重度徽章:critical|high|medium|low → 中文+配色。
export default function SeverityBadge({ severity }: { severity: string }) {
  const map: Record<string, string> = {
    critical: 'bg-red-500/10 text-red-500',
    high: 'bg-orange-500/10 text-orange-500',
    medium: 'bg-amber-500/10 text-amber-600',
    low: 'bg-sky-500/10 text-sky-600',
  };
  const zh: Record<string, string> = { critical: '严重', high: '高危', medium: '中危', low: '低危' };
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${map[severity] ?? map.low}`}>
      {zh[severity] ?? severity}
    </span>
  );
}
