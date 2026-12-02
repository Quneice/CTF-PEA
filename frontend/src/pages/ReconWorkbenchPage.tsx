import { useEffect, useMemo, useRef, useState } from 'react';
import { Radar, Trash2 } from 'lucide-react';
import { PENTEST_PANELS } from '@/components/pentest/panelRegistry';
import { RECON_TOOLS, type ReconRecord } from '@/lib/reconTypes';
import { usePentestJobEvents } from '@/lib/usePentestJobEvents';
import { usePentestToolsStore } from '@/stores/usePentestToolsStore';
import { useReconStore } from '@/stores/useReconStore';

/**
 * 侦察工作台:左侧目标列表(按 recon_records 归组),中间 6 个侦察工具执行
 * (复用 panelRegistry 面板,选中目标经 initialTarget 预填),右侧当前目标的
 * 情报汇总。记录由 server 后台同步器(~15s)从 sidecar 入库,页面 10s 轮询
 * 刷新;job 完成后再延迟一拍补一次拉取。
 */
export default function ReconWorkbenchPage() {
  const [toolId, setToolId] = useState(RECON_TOOLS[0].id);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const { targets, records, loadTargets, loadRecords, remove } = useReconStore();
  const { detail, job, running, loadTool, runTool, loadJob, cancelJob } = usePentestToolsStore();

  // 目标列表轮询(10s);选中目标变化时拉取对应记录。
  useEffect(() => {
    void loadTargets();
    const timer = setInterval(() => void loadTargets(), 10_000);
    return () => clearInterval(timer);
  }, [loadTargets]);

  useEffect(() => {
    void loadRecords(selected ?? undefined);
  }, [selected, loadRecords]);

  // 当前工具 schema(面板入参)。
  useEffect(() => {
    void loadTool(toolId);
  }, [toolId, loadTool]);

  // 执行区:切 tab/切目标时重挂载面板,让 initialTarget 作为初值生效。
  const jobId = job?.id ?? null;
  const pendingRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  usePentestJobEvents(jobId, (event) => {
    if (!jobId) return;
    if (event.event === 'progress' || event.event === 'done' || event.event === 'error' || event.event === 'cancelled') {
      void loadJob(jobId);
    }
    if (event.event === 'done') {
      // 等后台同步器(15s)入一拍后补拉。
      if (pendingRefresh.current) clearTimeout(pendingRefresh.current);
      pendingRefresh.current = setTimeout(() => {
        void loadTargets();
        void loadRecords(selected ?? undefined);
      }, 17_000);
    }
  });
  useEffect(() => () => {
    if (pendingRefresh.current) clearTimeout(pendingRefresh.current);
  }, []);

  const filteredTargets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter((t) => t.target.toLowerCase().includes(q) || (t.root_domain ?? '').toLowerCase().includes(q));
  }, [targets, search]);

  function onRun(params: Record<string, unknown>) {
    void runTool(toolId, params).then((id) => {
      if (id) void loadJob(id);
    });
  }

  function onCancel() {
    if (jobId) void cancelJob(jobId);
  }

  const Panel = PENTEST_PANELS[toolId];

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      <div className="flex items-center gap-2">
        <Radar className="h-5 w-5 text-emerald-500" />
        <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">侦察工作台</h1>
        <span className="text-xs text-slate-400">手动侦察结果按目标沉淀,任务提示词自动注入匹配情报</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
        {/* 左:目标列表 */}
        <aside className="flex min-h-0 flex-col rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 p-2 dark:border-slate-800">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索目标"
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {filteredTargets.length === 0 && (
              <p className="p-2 text-xs text-slate-400">
                还没有侦察记录。在中间选择工具对目标执行扫描,完成约 15 秒后自动出现在这里。
              </p>
            )}
            {filteredTargets.map((t) => (
              <button
                key={t.target}
                type="button"
                onClick={() => setSelected(t.target === selected ? null : t.target)}
                title={t.target}
                className={`mb-1 block w-full truncate rounded-md px-2 py-1.5 text-left text-[13px] ${
                  t.target === selected
                    ? 'bg-emerald-500/10 font-medium text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {t.target}
                <span className="ml-1 text-[11px] text-slate-400">{t.tools} 工具</span>
              </button>
            ))}
          </div>
        </aside>

        {/* 中:工具 tabs + 面板 */}
        <section className="flex min-h-0 flex-col gap-2">
          <div role="tablist" aria-label="侦察工具" className="flex flex-wrap gap-1">
            {RECON_TOOLS.map((t) => (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={t.id === toolId}
                onClick={() => setToolId(t.id)}
                className={`rounded-md px-3 py-1.5 text-sm ${
                  t.id === toolId
                    ? 'bg-emerald-500/10 font-medium text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            {Panel ? (
              <Panel
                key={`${toolId}:${selected ?? ''}`}
                tool={detail ?? { id: toolId, name: toolId, category: '', version: '', description: '', timeout_seconds: 0 }}
                job={job}
                running={running}
                onRun={onRun}
                onCancel={onCancel}
                initialTarget={selected ?? undefined}
              />
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400">该工具暂无专用面板,请从「渗透工具」页进入。</p>
            )}
          </div>
        </section>

        {/* 右:当前目标情报汇总 */}
        <aside className="flex min-h-0 flex-col rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-3 py-2 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">目标情报</h2>
            <p className="truncate text-xs text-slate-400" title={selected ?? undefined}>
              {selected ?? '未选择目标（显示全部）'}
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {records.length === 0 && <p className="p-2 text-xs text-slate-400">暂无记录。</p>}
            {RECON_TOOLS.map((t) => {
              const group = records.filter((r) => r.tool_id === t.id);
              if (group.length === 0) return null;
              return (
                <div key={t.id} className="mb-2 rounded-md border border-slate-200 p-2 dark:border-slate-800">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[13px] font-medium text-slate-700 dark:text-slate-200">
                      {t.label}
                      <span className="ml-1 rounded-full bg-slate-100 px-1.5 text-[11px] text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                        {group.length}
                      </span>
                    </span>
                  </div>
                  {group.map((r) => (
                    <ReconRecordRow key={r.job_id} record={r} onDelete={() => void remove(r.job_id)} />
                  ))}
                </div>
              );
            })}
          </div>
        </aside>
      </div>
    </div>
  );
}

function ReconRecordRow({ record, onDelete }: { record: ReconRecord; onDelete: () => void }) {
  const summary = summaryPreview(record);
  return (
    <details className="group mb-1 rounded-md bg-slate-50 px-2 py-1.5 dark:bg-slate-800/60">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
        <span className="truncate">{summary}</span>
        <span className="flex shrink-0 items-center gap-1">
          <span className="text-[11px] text-slate-400">{record.job_created_at.slice(0, 16).replace('T', ' ')}</span>
          <button
            type="button"
            aria-label={`删除记录 ${record.job_id}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onDelete();
            }}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-rose-500 dark:hover:bg-slate-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </span>
      </summary>
      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] text-slate-500 dark:text-slate-400">
        {JSON.stringify(record.summary, null, 2)}
      </pre>
    </details>
  );
}

/** 每工具一行要点预览(与提示词注入风格一致,摘要级)。 */
function summaryPreview(record: ReconRecord): string {
  const s = record.summary ?? {};
  const list = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v.filter((x) => typeof x === 'object' && x !== null) as Record<string, unknown>[]) : [];
  switch (record.tool_id) {
    case 'pentest.scan.web-fingerprint': {
      const cms = list(s.detected_cms).map((m) => `${m.name ?? m.cms_id}(${m.confidence ?? ''})`);
      return cms.length ? `指纹: ${cms.join('、')}` : '指纹: 无命中';
    }
    case 'pentest.scan.port-scan': {
      const ports = list(s.ports).map((m) => `${m.target ?? ''}:${m.port ?? ''}`);
      return ports.length ? `端口: ${ports.slice(0, 6).join('、')}${ports.length > 6 ? '…' : ''}` : '端口: 无开放';
    }
    case 'pentest.scan.subdomain-enum': {
      const rows = list(s.rows).map((m) => `${m.subdomain ?? ''}${m.ip ? `(${m.ip})` : ''}`);
      return rows.length ? `子域: ${rows.slice(0, 6).join('、')}${rows.length > 6 ? '…' : ''}` : '子域: 无';
    }
    case 'pentest.scan.dir-enum': {
      const rows = list(s.rows).map((m) => `${m.path ?? ''}(${m.status ?? ''})`);
      return rows.length ? `目录: ${rows.slice(0, 6).join('、')}${rows.length > 6 ? '…' : ''}` : '目录: 无命中';
    }
    case 'pentest.scan.jsfinder': {
      const urls = Array.isArray(s.urls) ? (s.urls as unknown[]) : [];
      return urls.length ? `JS 接口: ${urls.length} 条` : 'JS 接口: 无';
    }
    case 'web.http_headers':
      return `HTTP 头: status=${s.status_code ?? '?'}`;
    default:
      return record.tool_id;
  }
}
