import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, ListOrdered } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown';
import type { FindingDetailVm } from '@/stores/useFindingDetailStore';
import { useFindingTrafficStore } from '@/stores/useFindingTrafficStore';
import TrafficEvidenceViewer from '@/components/traffic/TrafficEvidenceViewer';

// 漏洞复现步骤面板(Task 14,语义对照 up:web/src/components/finding-reproduction-panel.tsx):
// reporter 报告结构化(## 复现步骤 + 步骤 N.)时,详情页用它替换 原始证据/流量/报告 三卡:
// - 解析 概述/影响与危害/受影响范围 + 逐步骤(标题/正文,剥离报文代码块)+ 最终结果/根因分析/修复建议;
// - 每步按绑定顺序配对证据流量,「查看报文」开 TrafficEvidenceViewer(桌面已有 Modal 封装)。
// 解析函数导出供 store 测试断言(findingDetail.test.ts)。

export interface ReproductionStep {
  number: number;
  title: string;
  body: string;
}

/** 报告是否带结构化复现步骤(上游 usesStructuredReproduction 同语义)。 */
export function usesStructuredReproduction(report: string): boolean {
  return (
    /^##\s+(?:复现步骤|测试过程|复现过程)\s*$/im.test(report) &&
    /^\s*(?:###\s*)?步骤\s*\d+[.、:：)）]/im.test(report)
  );
}

/** 截取某个 ## 章节正文(headings 为同义标题候选,命中第一个)。 */
export function reportSection(report: string, headings: string[]): string {
  const pattern = headings.join('|');
  const match = report.match(new RegExp(`^##\\s+(?:${pattern})\\s*$`, 'im'));
  if (!match || match.index === undefined) return '';
  const tail = report.slice(match.index + match[0].length);
  const end = tail.search(/^##\s+/m);
  return (end >= 0 ? tail.slice(0, end) : tail).trim();
}

function extractReproductionSection(report: string): string {
  return reportSection(report, ['复现步骤', '测试过程', '复现过程']);
}

/** 剥离报文/命令代码块:报文已在证据流量面板呈现,步骤正文只留文字。 */
function withoutPacket(text: string): string {
  return text.replace(/```(?:http|bash|shell|sh|json|text)?\s*\n[\s\S]*?```/gi, '').trim();
}

/** 解析复现步骤:无章节回退单步(evidence 兜底);有章节无编号时整段作为单步。 */
export function parseReproductionSteps(report: string, fallback: string): ReproductionStep[] {
  const section = extractReproductionSection(report);
  if (!section) {
    return [{ number: 1, title: '复现该漏洞', body: fallback.trim() || '暂无复现步骤' }];
  }
  const markers = [...section.matchAll(/^\s*(?:###\s*)?(?:步骤\s*)?(\d+)[.、:：)）]\s*(.+)$/gim)];
  if (markers.length === 0) {
    return [{ number: 1, title: '复现过程', body: withoutPacket(section) }];
  }
  return markers.map((marker, index) => {
    const start = marker.index ?? 0;
    const end = markers[index + 1]?.index ?? section.length;
    const raw = section.slice(start, end).trim();
    const rest = raw.slice(marker[0].length).trim();
    return {
      number: Number(marker[1]),
      title: marker[2].trim(),
      body: withoutPacket(rest),
    };
  });
}

/** Markdown 正文(桌面 renderMarkdown 安全子集)。 */
function Md({ text }: { text: string }) {
  return <div className="markdown-body">{renderMarkdown(text)}</div>;
}

export default function FindingReproductionPanel({ finding }: { finding: FindingDetailVm }) {
  const bindings = useFindingTrafficStore((s) => s.bindings);
  const loadTraffic = useFindingTrafficStore((s) => s.load);
  const [previewBindingId, setPreviewBindingId] = useState<string | null>(null);

  const findingId = finding.findingId || finding.id;
  useEffect(() => {
    if (!findingId) return;
    void loadTraffic(findingId);
  }, [findingId, loadTraffic]);

  const steps = useMemo(
    () => parseReproductionSteps(finding.report ?? '', finding.evidence || finding.summary),
    [finding.report, finding.evidence, finding.summary],
  );
  const overviewSections = ['概述', '影响与危害', '受影响范围']
    .map((heading) => ({ heading, content: reportSection(finding.report ?? '', [heading]) }))
    .filter((item) => item.content);
  const outcome = reportSection(finding.report ?? '', ['最终结果']);
  const rootCause = reportSection(finding.report ?? '', ['根因分析']);
  const remediation = reportSection(finding.report ?? '', ['修复建议']);

  return (
    <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800/60">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ListOrdered className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          复现步骤
        </h2>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 tabular-nums dark:bg-slate-800 dark:text-slate-300">
          {steps.length} 步 · {bindings.length || finding.trafficCount || 0} 条证据
        </span>
      </div>
      <div className="flex flex-col gap-3 p-4">
        {overviewSections.map((section) => (
          <div key={section.heading} className="markdown-body rounded-lg bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/60">
            {renderMarkdown(`## ${section.heading}\n\n${section.content}`)}
          </div>
        ))}
        {steps.map((step, index) => {
          const binding = bindings.find((b) => b.position === index) ?? bindings[index];
          return (
            <article
              key={`${step.number}-${step.title}`}
              className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="shrink-0 rounded-full border border-emerald-300 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-700 dark:text-emerald-300">
                  步骤 {step.number}
                </span>
                <h3 className="min-w-0 break-words text-sm font-semibold leading-5">{step.title}</h3>
              </div>
              {step.body ? (
                <div className="markdown-body mt-2 text-sm">
                  {renderMarkdown(step.body)}
                </div>
              ) : null}
              {binding ? (
                <button
                  type="button"
                  onClick={() => setPreviewBindingId(binding.id)}
                  className="mt-3 inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                  查看第 {index + 1} 步报文({binding.snapshot.method} {binding.snapshot.status})
                </button>
              ) : null}
            </article>
          );
        })}
        {outcome || rootCause || remediation ? (
          <div className="flex flex-col gap-3 border-t border-slate-200 pt-3 dark:border-slate-700">
            {outcome ? <Md text={`## 最终结果\n\n${outcome}`} /> : null}
            {rootCause ? <Md text={`## 根因分析\n\n${rootCause}`} /> : null}
            {remediation ? <Md text={`## 修复建议\n\n${remediation}`} /> : null}
          </div>
        ) : null}
      </div>
      <TrafficEvidenceViewer findingId={findingId} bindingId={previewBindingId} onClose={() => setPreviewBindingId(null)} />
    </section>
  );
}
