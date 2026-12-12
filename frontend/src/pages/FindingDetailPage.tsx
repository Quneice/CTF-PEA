import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, Bot, Copy, FileText, Loader2, ShieldAlert, MessageSquare } from 'lucide-react';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Select from '@/components/common/Select';
import Tabs from '@/components/common/Tabs';
import ConfidenceBadge from '@/components/finding/ConfidenceBadge';
import FindingAutoChat from '@/components/finding/FindingAutoChat';
import FindingReproductionPanel, { usesStructuredReproduction } from '@/components/finding/FindingReproductionPanel';
import SeverityBadge from '@/components/finding/SeverityBadge';
import RetestPanel from '@/components/finding/RetestPanel';
import ExplorationGraph, { nodeSummary } from '@/components/graph/ExplorationGraph';
import FindingTrafficPanel from '@/components/traffic/FindingTrafficPanel';
import { renderMarkdown } from '@/lib/markdown';
import { formatDate } from '@/lib/formatters';
import { KIND_META, viewKind } from '@/lib/graphLayout';
import type { ExploreNode } from '@/lib/types';
import { FINDING_STATUSES } from '@/stores/findingDto';
import { useExplorationGraphStore, type ExplorationGraphData } from '@/stores/useExplorationGraphStore';
import { useFindingDetailStore } from '@/stores/useFindingDetailStore';
import { useToastStore } from '@/stores/useToastStore';

// 漏洞详情页(Task 14,语义对照 up:web/src/app/(main)/function/findings/detail/page.tsx):
// - ?id=&context_task=&tab=:overview(摘要/复现/证据流量/报告/复测)/lineage(攻击链路图);
//   tab 同步进 URL(TaskDetailPage 同约定)。
// - lineage 复用 Task 7 ExplorationGraph + useExplorationGraphStore.loadLineage(只读画布
//   + 节点 Drawer 详情);证据流量复用 Task 8 FindingTrafficPanel;复测复用 Task 4 RetestPanel。
// - 生成报告为异步语义:POST generate-report 排队(reporter),2s 后重拉详情(上游同语义)。

const SEVERITY_OPTIONS = [
  { value: 'critical', label: '严重' },
  { value: 'high', label: '高危' },
  { value: 'medium', label: '中危' },
  { value: 'low', label: '低危' },
];

const STATUS_LABEL: Record<string, string> = Object.fromEntries(FINDING_STATUSES.map((s) => [s.value, s.label]));

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'confirmed':
    case 'resolved':
    case 'fixed':
      return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    case 'in_progress':
      return 'bg-sky-500/10 text-sky-600 dark:text-sky-400';
    case 'false_positive':
    case 'duplicate':
    case 'ignored':
      return 'bg-slate-500/10 text-slate-600 dark:text-slate-300';
    case 'risk_accepted':
      return 'bg-amber-500/10 text-amber-600 dark:text-amber-400';
    default:
      return 'bg-slate-500/10 text-slate-600 dark:text-slate-300';
  }
}

/** 右栏字段行:标签 + 值(上游 FieldRow 同布局)。 */
function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2.5">
      <span className="shrink-0 pt-0.5 text-xs text-slate-500 dark:text-slate-400">{label}</span>
      <div className="flex min-w-0 flex-col items-end gap-1 text-right text-sm">{children}</div>
    </div>
  );
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800/60">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** lineage 节点 Drawer:类型/状态/摘要/完整 payload。 */
function LineageNodeDrawer({ node, onClose }: { node: ExploreNode | null; onClose: () => void }) {
  const kind = node ? viewKind(node) : 'intent';
  const meta = KIND_META[kind];
  return (
    <Drawer open={node !== null} onClose={onClose} title={node ? `${meta.label} · #${node.id}` : ''} width="28rem">
      {node && (
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800">{meta.label}</span>
            {node.state && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800">{node.state}</span>}
            {node.priority > 0 && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs tabular-nums dark:bg-slate-800">P{node.priority}</span>}
            {node.inherited && node.sourceTaskId && (
              <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs text-slate-500 dark:border-slate-600 dark:text-slate-400">
                继承自任务 #{node.sourceTaskId}
              </span>
            )}
          </div>
          <div className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60">
            {nodeSummary(node) || '(无摘要)'}
          </div>
          {node.payload && (
            <div>
              <p className="mb-1 text-xs text-slate-400">payload</p>
              <pre className="max-h-72 overflow-auto rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all dark:bg-slate-800/60">
                {node.payload}
              </pre>
            </div>
          )}
          <p className="text-xs text-slate-400">{formatDate(node.ts)}</p>
        </div>
      )}
    </Drawer>
  );
}

/** 攻击链路图:任务初始节点 → 本漏洞节点的子图(Task 7 画布 + lineage 数据源)。 */
export function FindingLineageView({ findingId }: { findingId: string }) {
  const [data, setData] = useState<ExplorationGraphData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<ExploreNode | null>(null);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    setSelected(null);
    // loadLineage 失败(如 finding 不存在)返回 null,不污染主图状态
    void useExplorationGraphStore
      .getState()
      .loadLineage(findingId)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [findingId]);

  // 加载中不挂载画布(React Flow 较重;无链路的漏洞全程不挂载)
  if (!loaded) {
    return (
      <p className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400 dark:text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> 加载攻击链路…
      </p>
    );
  }
  if (!data || data.nodes.length === 0) {
    return <EmptyState title="暂无攻击链路" hint="该漏洞没有可回溯的探索节点(未关联执行记录)" />;
  }
  return (
    <>
      <ExplorationGraph
        nodes={data.nodes}
        edges={data.edges}
        onNodeSelect={setSelected}
        height="68vh"
        emptyHint="暂无攻击链路"
      />
      <LineageNodeDrawer node={selected} onClose={() => setSelected(null)} />
    </>
  );
}

export default function FindingDetailPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const push = useToastStore((s) => s.push);
  const id = params.get('id') ?? '';
  const contextTask = params.get('context_task') ?? '';
  const tab = params.get('tab') === 'lineage' ? 'lineage' : 'overview';

  const finding = useFindingDetailStore((s) => s.finding);
  const loading = useFindingDetailStore((s) => s.loading);
  const loaded = useFindingDetailStore((s) => s.loaded);
  const error = useFindingDetailStore((s) => s.error);
  const generating = useFindingDetailStore((s) => s.generating);
  const load = useFindingDetailStore((s) => s.load);
  const patch = useFindingDetailStore((s) => s.patch);
  const generateReport = useFindingDetailStore((s) => s.generateReport);

  const [chatOpen, setChatOpen] = useState(false);
  const [reportChatOpen, setReportChatOpen] = useState(false);
  // 生成报告后的延迟 reload 句柄:切漏洞/卸载时取消,避免陈旧 load 覆盖新页
  const reloadTimer = useRef(0);
  const reload = () => void load(id, contextTask || undefined);

  useEffect(() => {
    if (id) reload();
    return () => {
      window.clearTimeout(reloadTimer.current);
      useFindingDetailStore.getState().reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, contextTask, load]);

  const setTab = (key: string) => {
    const next = new URLSearchParams(params);
    if (key === 'overview') next.delete('tab');
    else next.set('tab', key);
    setParams(next, { replace: true });
  };

  const changeSeverity = async (severity: string) => {
    if (!finding || finding.inherited || severity === finding.severity) return;
    const updated = await patch(id, { severity });
    push(updated ? `严重度已调整为${SEVERITY_OPTIONS.find((o) => o.value === severity)?.label ?? severity}` : '严重度调整失败', updated ? 'success' : 'error');
  };

  const changeStatus = async (status: string) => {
    if (!finding || finding.inherited || status === finding.status) return;
    const updated = await patch(id, { status });
    push(updated ? `状态已调整为${STATUS_LABEL[status] ?? status}` : '状态调整失败', updated ? 'success' : 'error');
  };

  const onGenerateReport = async () => {
    const convId = await generateReport(id);
    if (convId) {
      push('已排队生成报告,完成后自动刷新', 'success');
      // reporter 异步落库:2s 后重拉一次(上游同语义;按钮保持可用以应对延迟)
      window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(reload, 2000);
    } else {
      push(useFindingDetailStore.getState().generateError ?? '生成报告失败', 'error');
    }
  };

  const copyReport = async () => {
    if (!finding?.report) return;
    try {
      await navigator.clipboard.writeText(finding.report);
      push('报告已复制', 'success');
    } catch {
      push('复制失败', 'error');
    }
  };

  const backHref = contextTask ? `/tasks/${contextTask}?tab=findings` : '/findings';
  const title = finding?.name || finding?.vulnClass || '漏洞详情';

  if (!finding) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
        {loading || !loaded ? (
          <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
          </p>
        ) : (
          <EmptyState
            icon={ShieldAlert}
            title="未找到漏洞"
            hint={error ?? `#${id}`}
            action={
              <Link to={backHref} className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
                返回
              </Link>
            }
          />
        )}
      </div>
    );
  }

  const structured = usesStructuredReproduction(finding.report ?? '');
  const findingId = finding.findingId || finding.id;

  return (
    <div className="flex min-w-0 flex-col">
      {/* 头部:返回/案例入口/标题/徽章/AI 对话/生成报告 + tab 条 */}
      <header className="sticky top-0 z-10 flex flex-col gap-1 border-b border-slate-200 bg-white/95 px-4 py-2.5 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95 lg:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={backHref}
            title="返回"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <ShieldAlert className="h-4 w-4 shrink-0 text-slate-400" />
          {finding.caseId && (
            <Link
              to={`/findings/case?id=${finding.caseId}${contextTask ? `&context_task=${contextTask}` : ''}`}
              className="rounded-md border border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              归并案例 #{finding.caseId}
            </Link>
          )}
          <h1 className="max-w-md truncate text-sm font-semibold" title={title}>
            {title}
          </h1>
          <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            #{findingId}
          </code>
          <SeverityBadge severity={finding.severity} />
          <ConfidenceBadge confidence={finding.confidence} evidenceType={finding.evidenceType} />
          <span className={`rounded-full px-2 py-0.5 text-xs ${statusBadgeClass(finding.status)}`}>
            {STATUS_LABEL[finding.status] ?? finding.status}
          </span>
          {finding.inherited && finding.sourceTaskId && (
            <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs text-slate-500 dark:border-slate-600 dark:text-slate-400">
              继承自任务 #{finding.sourceTaskId}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              title="在对话页(独立渗透 Agent)带着本漏洞上下文继续深入测试"
              onClick={() => navigate(`/chat?finding=${encodeURIComponent(findingId)}&agent=pentest`)}
              className="inline-flex items-center gap-1 rounded-md border border-violet-300 px-2 py-1 text-xs text-violet-600 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-400 dark:hover:bg-violet-950/40"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              拉回对话页测试
            </button>
            <button
              type="button"
              onClick={() => setChatOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Bot className="h-3.5 w-3.5" />
              AI 对话
            </button>
            {/* 报告对话:reporter 会话(initialConversationId = report_conversation_id,上游同入口) */}
            {!finding.inherited && (
              <button
                type="button"
                onClick={() => setReportChatOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <FileText className="h-3.5 w-3.5" />
                报告对话
              </button>
            )}
            {!finding.inherited && (
              <button
                type="button"
                onClick={() => void onGenerateReport()}
                disabled={generating}
                title="重新跑 reporter 生成结构化复现步骤与报告"
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                {finding.report ? '重新生成报告' : '生成报告'}
              </button>
            )}
          </div>
        </div>
        <Tabs
          tabs={[
            { key: 'overview', label: '概览' },
            { key: 'lineage', label: '攻击链路' },
          ]}
          active={tab}
          onChange={setTab}
        />
      </header>

      <div className="min-w-0 flex-1 p-2">
        {tab === 'overview' ? (
          <div className="grid min-w-0 gap-4 lg:grid-cols-3">
            {/* 左栏 */}
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
              <Card title="漏洞摘要">
                <p className="whitespace-pre-wrap text-sm leading-relaxed">{finding.summary || '暂无摘要'}</p>
                {(finding.endpoint || finding.parameter) && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    {finding.endpoint && (
                      <span>
                        接口 <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{finding.endpoint}</code>
                      </span>
                    )}
                    {finding.parameter && (
                      <span>
                        参数 <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{finding.parameter}</code>
                      </span>
                    )}
                  </div>
                )}
              </Card>
              {structured ? (
                <FindingReproductionPanel finding={finding} />
              ) : (
                <>
                  <Card title="原始证据">
                    {finding.evidence ? (
                      <pre className="max-h-[46vh] overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs dark:bg-slate-800/60">
                        {finding.evidence}
                      </pre>
                    ) : (
                      <p className="text-sm text-slate-500 dark:text-slate-400">暂无原始证据</p>
                    )}
                  </Card>
                  {/* 证据流量(Task 8 面板;继承漏洞只读) */}
                  <div>
                    <FindingTrafficPanel key={`traffic:${findingId}`} findingId={findingId} readOnly={finding.inherited} />
                  </div>
                  <Card
                    title="详细报告"
                    action={
                      <div className="flex items-center gap-2">
                        {finding.report && (
                          <button
                            type="button"
                            onClick={() => void copyReport()}
                            title="复制报告 Markdown"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            复制
                          </button>
                        )}
                      </div>
                    }
                  >
                    <div className="flex flex-col gap-3">
                      {finding.reportStale && (
                        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                          证据已更新,报告可能过时;可重新生成报告。
                        </p>
                      )}
                      {finding.report ? (
                        <div className="markdown-body text-sm">{renderMarkdown(finding.report)}</div>
                      ) : (
                        <p className="text-sm text-slate-500 dark:text-slate-400">暂无报告;点右上角「生成报告」让 reporter 补生成。</p>
                      )}
                    </div>
                  </Card>
                </>
              )}
            </div>

            {/* 右栏:状态区 + 复测 */}
            <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-24 lg:self-start">
              <Card title="处置">
                <div className="divide-y divide-slate-100 dark:divide-slate-800/60">
                  <FieldRow label="漏洞 ID">
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      #{findingId}
                    </code>
                  </FieldRow>
                  <FieldRow label="严重等级">
                    {finding.inherited ? (
                      <SeverityBadge severity={finding.severity} />
                    ) : (
                      <Select value={finding.severity} onChange={(v) => void changeSeverity(v)} options={SEVERITY_OPTIONS} />
                    )}
                  </FieldRow>
                  <FieldRow label="处理状态">
                    {finding.inherited ? (
                      <span className={`rounded-full px-2 py-0.5 text-xs ${statusBadgeClass(finding.status)}`}>
                        {STATUS_LABEL[finding.status] ?? finding.status}
                      </span>
                    ) : (
                      <Select
                        value={finding.status}
                        onChange={(v) => void changeStatus(v)}
                        options={FINDING_STATUSES.map((s) => ({ value: s.value, label: s.label }))}
                      />
                    )}
                  </FieldRow>
                  <FieldRow label="漏洞类型">
                    {finding.vulnClass ? (
                      <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">{finding.vulnClass}</code>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </FieldRow>
                  <FieldRow label="涉及资产">
                    {finding.assets.length > 0 ? (
                      <div className="flex flex-wrap justify-end gap-1">
                        {finding.assets.map((a) => {
                          const ip = a.ip ? (a.port > 0 ? `${a.ip}:${a.port}` : a.ip) : "";
                          const showIp = ip !== "" && a.label !== "" && !a.label.includes(a.ip);
                          const text = a.label || ip;
                          return (
                            <code
                              key={a.id}
                              title={`${a.type} · ${a.label}${ip ? ` · ${ip}` : ""}`}
                              className="max-w-64 truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800"
                            >
                              {text}
                              {showIp ? ` · ${ip}` : ""}
                            </code>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </FieldRow>
                  <FieldRow label="所属任务">
                    {finding.taskId ? (
                      <Link
                        to={`/tasks/${finding.taskId}`}
                        title={finding.taskDescription}
                        className="inline-flex max-w-64 items-center gap-1 truncate text-emerald-600 hover:underline dark:text-emerald-400"
                      >
                        <span className="truncate">{finding.taskDescription || `#${finding.taskId}`}</span>
                        <ArrowUpRight className="h-3 w-3 shrink-0" />
                      </Link>
                    ) : (
                      <span className="text-slate-400">任务已删除</span>
                    )}
                  </FieldRow>
                  <FieldRow label="发现时间">
                    <span className="tabular-nums">{formatDate(finding.ts)}</span>
                  </FieldRow>
                </div>
              </Card>
              {/* 复测(Task 4 面板;继承漏洞只读) */}
              <RetestPanel
                key={`retest:${findingId}`}
                findingId={findingId}
                findingName={finding.name}
                readOnly={finding.inherited}
                onCompleted={reload}
              />
            </div>
          </div>
        ) : (
          <FindingLineageView findingId={findingId} />
        )}
      </div>

      <FindingAutoChat
        findingId={findingId}
        findingTitle={title}
        open={chatOpen}
        onOpenChange={setChatOpen}
      />
      <FindingAutoChat
        findingId={findingId}
        findingTitle={title}
        agentKey="reporter"
        agentLabel="报告 Agent"
        promptPlaceholder="让报告 Agent 补充或修订报告…"
        initialConversationId={finding.reportConversationId}
        open={reportChatOpen}
        onOpenChange={setReportChatOpen}
      />
    </div>
  );
}
