import { useState } from 'react';
import { Plus, ShieldCheck, Trash2, Upload } from 'lucide-react';
import Select from '@/components/common/Select';
import { useToastStore } from '@/stores/useToastStore';
import { useTaskOverviewStore } from '@/stores/useTaskOverviewStore';

// 测试范围卡(语义对照 up:overview-tab 测试范围卡):覆盖度分母 + 授权边界,可手动增删。
// 台账 Ruling-1:批量导入直接用 lib/companyScope(parseScopeText 逐行自动归类)+ textarea
// 自实现,不复用 Task 10 的 ScopeTextEditor,也不做回填替换;server 无批量端点,
// store 侧逐条 POST,失败的行逐条回报(不中断整批)。
// 单条新增保留上游的显式 kind 选择(server AddAgentScope 认 company|root_domain|subdomain|ip|cidr|icp|keyword)。

const KIND_OPTIONS = [
  { value: 'root_domain', label: '根域名' },
  { value: 'subdomain', label: '子域名' },
  { value: 'ip', label: 'IP' },
  { value: 'cidr', label: '网段' },
  { value: 'icp', label: 'ICP' },
  { value: 'keyword', label: '关键词' },
  { value: 'company', label: '企业' },
];

const KIND_LABEL: Record<string, string> = {
  company: '企业',
  root_domain: '根域名',
  subdomain: '子域名',
  ip: 'IP',
  cidr: '网段',
  icp: 'ICP',
  keyword: '关键词',
};

const SOURCE_LABEL: Record<string, string> = { auto: '自动', agent: 'Agent', manual: '手动' };

function rowValue(row: { value: string; domain: string; net: string; companyName: string; kind: string }): string {
  if (row.kind === 'company') return row.companyName || '—';
  return row.value || row.domain || row.net || '—';
}

const KIND_PLACEHOLDER: Record<string, string> = {
  company: '企业名称或 ID(需已存在)',
  root_domain: 'example.com',
  subdomain: 'api.example.com',
  ip: '203.0.113.10',
  cidr: '192.168.0.0/16',
  icp: '京ICP备xxxxxx号',
  keyword: '关键词',
};

interface ScopeCardProps {
  taskId: string;
}

export default function ScopeCard({ taskId }: ScopeCardProps) {
  const scope = useTaskOverviewStore((s) => s.scope);
  const busy = useTaskOverviewStore((s) => s.scopeBusy);
  const importing = useTaskOverviewStore((s) => s.importing);
  const error = useTaskOverviewStore((s) => s.scopeError);
  const addScope = useTaskOverviewStore((s) => s.addScope);
  const deleteScope = useTaskOverviewStore((s) => s.deleteScope);
  const importScopeText = useTaskOverviewStore((s) => s.importScopeText);
  const push = useToastStore((s) => s.push);

  const [kind, setKind] = useState('root_domain');
  const [value, setValue] = useState('');
  const [importText, setImportText] = useState('');

  const submitAdd = () => {
    if (!value.trim() || busy) return;
    void addScope(taskId, kind, value).then((ok) => {
      if (ok) setValue('');
    });
  };

  const runImport = () => {
    if (!importText.trim() || importing) return;
    void importScopeText(taskId, importText).then((result) => {
      if (result.added > 0 || result.failed.length > 0) {
        if (result.failed.length > 0) {
          push(`批量导入:${result.added} 条成功,${result.failed.length} 条失败(首条:${result.failed[0]})`, 'error');
        } else {
          push(`批量导入 ${result.added} 条范围规则`, 'success');
        }
        setImportText('');
      }
    });
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
        测试范围
        <span className="text-xs font-normal text-slate-400 dark:text-slate-500">
          共 {scope.length} 条 · 覆盖度分母与授权边界,含来源任务继承的规则
        </span>
      </div>

      {/* 批量导入:逐行自动归类(domain→根域名 / ip / 网段 / ICP / 关键词) */}
      <div className="space-y-2 rounded-lg border border-dashed border-slate-300 p-3 dark:border-slate-700">
        <textarea
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          rows={4}
          placeholder={'每行一条,自动归类:\nexample.com → 根域名\n10.0.0.0/24 → 网段\n203.0.113.10 → IP\n京ICP备… → ICP / 关键词'}
          className="input w-full resize-y font-mono text-xs"
          disabled={importing}
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={runImport}
            disabled={importing || !importText.trim()}
            className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {importing ? '导入中…' : '批量导入'}
          </button>
          <span className="text-xs text-slate-400 dark:text-slate-500">失败行会逐条提示,不中断整批导入。</span>
        </div>
      </div>

      {/* 单条新增(显式 kind) */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-28">
          <Select value={kind} onChange={setKind} options={KIND_OPTIONS} />
        </div>
        <input
          className="input w-64 flex-1 font-mono text-sm"
          placeholder={KIND_PLACEHOLDER[kind] ?? '范围值'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitAdd();
          }}
          disabled={busy}
        />
        <button
          type="button"
          onClick={submitAdd}
          disabled={busy || !value.trim()}
          aria-label="新增范围"
          className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Plus className="h-3.5 w-3.5" />
          新增
        </button>
        {error && <span className="text-xs text-red-500">{error}</span>}
      </div>

      {/* 范围列表 */}
      {scope.length > 0 ? (
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {scope.map((row) => {
            const own = row.taskId === taskId;
            return (
              <div
                key={row.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700"
              >
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {KIND_LABEL[row.kind] ?? row.kind}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={rowValue(row)}>
                  {rowValue(row)}
                </span>
                <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">
                  {SOURCE_LABEL[row.source] ?? row.source}
                </span>
                {own ? (
                  <button
                    type="button"
                    onClick={() => void deleteScope(taskId, row.id)}
                    title="删除"
                    aria-label={`删除范围 ${rowValue(row)}`}
                    className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-500 dark:text-slate-400 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">来源任务</span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-slate-400 dark:text-slate-500">暂无范围规则,可粘贴批量导入或逐条添加。</p>
      )}
    </div>
  );
}
