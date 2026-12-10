import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Bug } from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import SeverityBadge from '@/components/finding/SeverityBadge';
import RetestPanel from '@/components/finding/RetestPanel';
import { ApiError, api } from '@/lib/api';
import { useRetestsStore } from '@/stores/useRetestsStore';

// 复测 tab:本任务漏洞列表 + 选中漏洞的复测面板。
// up:detail/_tabs/retests-tab.tsx 桌面化:任务域走 /exploration/findings?task=<id>
// (server 任务分支返回裸数组,≤200 条,筛选/分页在本地做);进行中的复测角标来自
// /exploration/findings/retests/active。全局 findings 页(Task 13)复用同一 RetestPanel。

const PAGE_SIZE = 20;

const SEVERITY_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'critical', label: '严重' },
  { value: 'high', label: '高危' },
  { value: 'medium', label: '中危' },
  { value: 'low', label: '低危' },
];

interface TaskFindingRow {
  id: string;
  findingId: string;
  name: string;
  vulnclass: string;
  severity: string;
  status: string;
  summary: string;
}

function findingLabel(f: TaskFindingRow): string {
  return f.name?.trim() || f.vulnclass || '未命名漏洞';
}

export default function RetestsTab({ taskId }: { taskId: string }) {
  const { active, loadActive } = useRetestsStore();
  const [rows, setRows] = useState<TaskFindingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [severity, setSeverity] = useState('');
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      // 任务分支(带 task 参数)返回裸数组(≤200 条,本地筛选/分页);字段映射沿用 Phase 1 契约
      const list = await api<Record<string, unknown>[]>(`/api/exploration/findings?task=${encodeURIComponent(taskId)}`);
      setRows(
        (Array.isArray(list) ? list : []).map((f) => ({
          id: String(f.id ?? ''),
          findingId: String(f.finding_id ?? f.id ?? ''),
          name: String(f.name ?? ''),
          vulnclass: String(f.vulnclass ?? ''),
          severity: String(f.severity ?? 'low'),
          status: String(f.status ?? 'pending'),
          summary: String(f.summary ?? ''),
        })),
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载任务漏洞失败');
    } finally {
      setLoading(false);
    }
    void loadActive();
  };

  useEffect(() => {
    void refresh();
    setSelectedId('');
    setPage(1);
    setSeverity('');
    setAppliedQuery('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  const filtered = useMemo(() => {
    const q = appliedQuery.trim().toLowerCase();
    return rows.filter(
      (f) =>
        (severity === '' || f.severity === severity) &&
        (q === '' ||
          findingLabel(f).toLowerCase().includes(q) ||
          f.summary.toLowerCase().includes(q) ||
          f.vulnclass.toLowerCase().includes(q)),
    );
  }, [rows, severity, appliedQuery]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const selected = filtered.find((f) => f.id === selectedId) ?? pageRows[0] ?? null;
  const activeFindingIds = new Set(active.map((a) => a.findingId));
  const hasFilters = severity !== '' || appliedQuery.trim() !== '';

  return (
    <div className="flex flex-col gap-4">
      {/* 筛选条 */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-32">
          <Select value={severity} onChange={(v) => { setSeverity(v); setPage(1); }} options={SEVERITY_OPTIONS} />
        </div>
        <div className="w-full sm:w-72">
          <DebouncedSearch
            value={query}
            onChange={setQuery}
            onSearch={(v) => {
              setAppliedQuery(v);
              setPage(1);
            }}
            placeholder="检索漏洞内容"
          />
        </div>
        {error && (
          <div className="flex items-center gap-2 text-sm text-red-500">
            <span>{error}</span>
            <button type="button" onClick={() => void refresh()} className="rounded border border-red-400 px-2 py-0.5 text-xs">
              重试
            </button>
          </div>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        {/* 左列:漏洞选择列表 */}
        <div className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <p className="text-sm font-semibold">选择漏洞 · {filtered.length}</p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">查看本任务漏洞的复测记录,或发起新的复测。</p>
          </div>
          <div className="max-h-96 min-h-0 overflow-y-auto p-2">
            {loading && rows.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">加载中…</div>
            ) : pageRows.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  icon={Bug}
                  title={hasFilters ? '当前筛选暂无漏洞' : '暂无可复测漏洞'}
                  hint={hasFilters ? '请调整风险等级或搜索关键词。' : '本任务发现漏洞后,可在这里手动发起复测。'}
                />
              </div>
            ) : (
              pageRows.map((f) => {
                const isActive = activeFindingIds.has(f.findingId);
                const isSelected = selected?.id === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedId(f.id)}
                    className={`flex w-full flex-col items-start gap-2 rounded-lg px-3 py-2.5 text-left ${
                      isSelected ? 'bg-emerald-500/10' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="line-clamp-2 w-full break-words text-sm">{findingLabel(f)}</span>
                    <span className="flex flex-wrap items-center gap-2">
                      <SeverityBadge severity={f.severity} />
                      <span className="rounded-full bg-slate-500/10 px-2 py-0.5 text-xs text-slate-600 dark:text-slate-300">
                        {f.status}
                      </span>
                      {isActive && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-600 dark:text-amber-400">复测中</span>}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          {filtered.length > PAGE_SIZE && (
            <div className="border-t border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <Pagination page={safePage} totalPages={totalPages} onPage={setPage} total={filtered.length} />
            </div>
          )}
        </div>

        {/* 右列:选中漏洞摘要 + 复测面板 */}
        {selected ? (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="min-w-0 flex-1 break-words font-medium">{findingLabel(selected)}</h2>
              <Link
                to={`/findings/detail?id=${selected.findingId || selected.id}`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                漏洞详情
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <p className="line-clamp-3 break-words text-sm text-slate-500 dark:text-slate-400">{selected.summary}</p>
            <RetestPanel key={selected.id} findingId={selected.findingId || selected.id} findingName={findingLabel(selected)} onCompleted={() => void refresh()} />
          </div>
        ) : (
          <div className="hidden lg:block" />
        )}
      </div>
    </div>
  );
}
