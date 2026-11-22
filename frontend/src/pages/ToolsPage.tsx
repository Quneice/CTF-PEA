import { useEffect, useState } from 'react';
import { RotateCcw, Save, Search, Wrench } from 'lucide-react';
import CustomToolForm from '@/components/tools/CustomToolForm';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Switch from '@/components/common/Switch';
import Tabs from '@/components/common/Tabs';
import { filterTools, useToolsStore, type ToolInfo } from '@/stores/useToolsStore';
import { useToastStore } from '@/stores/useToastStore';

// 工具管理页(对照 up:web/src/app/(main)/system/tools/page.tsx,984 行):
// - 页签:内置工具 / 自定义工具;卡片网格 + 检索(key/描述/绑定 agent)
// - 行内开关(乐观更新);点卡片开抽屉:内置 = 描述/参数 schema(结构只读,仅改描述与默认)/
//   绑定/开关 + 恢复默认;自定义 = 完整编辑表单(三类可执行 + shell 环境声明)+ 测试面板
// - 流量工具(traffic_search/traffic_get)受全局流量捕获开关门控:捕获关闭时绑定/启用不可用

// 与 server traffic.SeedToolMetas 对齐的流量工具 key(捕获关闭时不可用)
const TRAFFIC_TOOL_KEYS = new Set(['traffic_search', 'traffic_get']);

export default function ToolsPage() {
  const push = useToastStore((s) => s.push);
  const { items, loading, error, agents, captureOn, load, toggleToolEnabled, resetTool } = useToolsStore();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('system');
  /** 打开的内置工具编辑抽屉(工具 key) */
  const [builtinKey, setBuiltinKey] = useState<string | null>(null);
  /** 自定义工具表单:ToolInfo=编辑 / 'new'=新建 / null=关闭 */
  const [customEdit, setCustomEdit] = useState<ToolInfo | 'new' | null>(null);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matched = filterTools(items, query.trim());
  const systemTools = matched.filter((t) => t.system);
  const customTools = matched.filter((t) => !t.system);
  const allSystemCount = items.filter((t) => t.system).length;
  const allCustomCount = items.filter((t) => !t.system).length;
  const selectedBuiltin = builtinKey ? (items.find((t) => t.key === builtinKey) ?? null) : null;

  // 点卡片:内置开绑定抽屉,自定义开完整编辑表单
  const openTool = (t: ToolInfo) => (t.system ? setBuiltinKey(t.key) : setCustomEdit(t));

  const handleToggle = (t: ToolInfo) => {
    void toggleToolEnabled(t).then((ok) => {
      if (ok) push(`已${t.enabled ? '停用' : '启用'}工具 ${t.key}`, 'success');
      else push(useToolsStore.getState().error || '开关更新失败', 'error');
    });
  };

  const handleReset = (key: string) => {
    void resetTool(key).then((ok) => {
      if (ok) {
        push(`已恢复默认:${key}`, 'success');
        setBuiltinKey(null);
      } else push(useToolsStore.getState().error || '恢复默认失败', 'error');
    });
  };

  const grid = (list: ToolInfo[]) =>
    list.length === 0 ? (
      <EmptyState
        icon={Wrench}
        title={query.trim() ? '没有匹配的工具' : '暂无工具'}
        hint={query.trim() ? `检索词「${query.trim()}」无命中。` : tab === 'system' ? '内置工具由服务端装配。' : '点上方「新建自定义工具」创建。'}
      />
    ) : (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((t) => (
          <ToolCard
            key={t.key}
            tool={t}
            onClick={() => openTool(t)}
            onToggle={() => handleToggle(t)}
            captureOn={captureOn}
          />
        ))}
      </div>
    );

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 头部 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">工具</h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">
            agent 可调用的工具目录;绑定决定装配范围,启用决定是否注入
          </p>
        </div>
        <div className="w-64">
          <DebouncedSearch value={query} onChange={setQuery} onSearch={setQuery} placeholder="检索 key / 描述 / 绑定 agent" />
        </div>
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      <Tabs
        tabs={[
          { key: 'system', label: `内置工具(${allSystemCount})` },
          { key: 'custom', label: `自定义工具(${allCustomCount})` },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'custom' && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setCustomEdit('new')}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
          >
            新建自定义工具
          </button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">加载中…</p>
      ) : tab === 'system' ? (
        grid(systemTools)
      ) : (
        grid(customTools)
      )}

      {/* 内置工具编辑抽屉 */}
      <Drawer open={selectedBuiltin !== null} onClose={() => setBuiltinKey(null)} title={selectedBuiltin?.key ?? ''} width="38rem">
        {selectedBuiltin && (
          <BuiltinToolEditor
            key={selectedBuiltin.key}
            tool={selectedBuiltin}
            agents={agents}
            captureOn={captureOn}
            onSave={(patch) => {
              void useToolsStore.getState().updateTool(selectedBuiltin.key, patch).then((ok) => {
                if (ok) {
                  push(`工具已保存:${selectedBuiltin.key}`, 'success');
                  setBuiltinKey(null);
                } else push(useToolsStore.getState().error || '工具保存失败', 'error');
              });
            }}
            onReset={() => handleReset(selectedBuiltin.key)}
          />
        )}
      </Drawer>

      {/* 自定义工具表单(新建/编辑) */}
      <CustomToolForm
        open={customEdit !== null}
        edit={customEdit === 'new' || customEdit === null ? null : customEdit}
        onClose={() => setCustomEdit(null)}
      />
    </div>
  );
}

// ---- 工具卡片 ----

function ToolCard({
  tool,
  onClick,
  onToggle,
  captureOn,
}: {
  tool: ToolInfo;
  onClick: () => void;
  onToggle: () => void;
  captureOn: boolean;
}) {
  const trafficGated = TRAFFIC_TOOL_KEYS.has(tool.key) && !captureOn;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
      className="flex cursor-pointer flex-col gap-2 rounded-lg border border-slate-200 p-4 text-left transition-colors hover:border-emerald-500/50 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-medium text-slate-800 dark:text-slate-100">{tool.key}</span>
        {tool.system ? (
          <span className="rounded bg-slate-100 px-1.5 py-0 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">内置</span>
        ) : (
          <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
            自定义·{tool.kind}
          </span>
        )}
        {tool.deferred && (
          <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">deferred</span>
        )}
        {trafficGated && (
          <span
            className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0 text-[10px] text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"
            title="全局流量捕获关闭,该工具暂不可用"
          >
            需流量捕获
          </span>
        )}
        {!tool.enabled && (
          <span className="rounded border border-red-300 px-1.5 py-0 text-[10px] text-red-500 dark:border-red-900/60 dark:text-red-400">已停用</span>
        )}
        <span
          className="ml-auto rounded bg-slate-100 px-1.5 py-0 text-[10px] tabular-nums text-slate-500 dark:bg-slate-800 dark:text-slate-400"
          title={`运行时调用 ${tool.calls} 次`}
        >
          调用 {tool.calls}
        </span>
      </div>
      <p className="line-clamp-1 h-4 text-xs text-slate-500 dark:text-slate-400">{tool.description || '(无描述)'}</p>
      <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
        {tool.agents.length === 0 && <span className="text-[10px] text-slate-400 dark:text-slate-500">未绑定 agent(默认不装配)</span>}
        {tool.agents.map((a) => (
          <span key={a} className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {a}
          </span>
        ))}
        <span className="ml-auto" onClick={(e) => e.stopPropagation()}>
          <Switch checked={tool.enabled} onChange={onToggle} />
        </span>
      </div>
    </div>
  );
}

// ---- 参数行(schema.properties 拍平;结构只读,仅描述/默认可改)----

interface ParamRow {
  name: string;
  type: string;
  required: boolean;
  description: string;
  defaultStr: string; // "" = 未声明默认
  scalar: boolean;
  parentKey?: string; // 数组参数 items.properties 的子字段
}

/** schema.properties → 行列表(name/type/required 只读;数组参数展开一层子字段)。 */
function toRows(schema: unknown): ParamRow[] {
  const props = ((schema as { properties?: Record<string, Record<string, unknown>> } | null)?.properties ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const required = new Set<string>(((schema as { required?: string[] } | null)?.required as string[]) ?? []);
  const rows: ParamRow[] = [];
  const scalarOf = (type: string) => ['string', 'integer', 'number', 'boolean'].includes(type);
  for (const [name, p] of Object.entries(props)) {
    const type = String(p?.type ?? '');
    const hasDefault = p != null && 'default' in p && p.default != null;
    rows.push({
      name,
      type,
      required: required.has(name),
      description: String(p?.description ?? ''),
      defaultStr: hasDefault ? String(p.default) : '',
      scalar: scalarOf(type),
    });
    if (type === 'array') {
      const itemProps = (p as { items?: { properties?: Record<string, Record<string, unknown>>; required?: string[] } }).items?.properties;
      const itemRequired = new Set<string>(
        ((p as { items?: { required?: string[] } }).items?.required as string[]) ?? [],
      );
      for (const [subName, subP] of Object.entries(itemProps ?? {})) {
        const subType = String(subP?.type ?? '');
        const subHasDefault = subP != null && 'default' in subP && subP.default != null;
        rows.push({
          name: subName,
          type: subType,
          required: itemRequired.has(subName),
          description: String(subP?.description ?? ''),
          defaultStr: subHasDefault ? String(subP.default) : '',
          scalar: scalarOf(subType),
          parentKey: name,
        });
      }
    }
  }
  return rows;
}

/** 默认串 → 类型化 JSON 值;空串返回 undefined(删除 default 键)。 */
function coerceDefault(type: string, raw: string): unknown {
  const s = raw.trim();
  if (s === '') return undefined;
  if (type === 'integer' || type === 'number') {
    const n = Number(s);
    return Number.isNaN(n) ? undefined : n;
  }
  if (type === 'boolean') return s === 'true';
  return raw;
}

/** 行写回 schema 深拷贝(结构不动;数组参数子字段同步)。 */
function applyRows(schema: unknown, rows: ParamRow[]): Record<string, unknown> {
  const next = structuredClone((schema ?? {}) as Record<string, unknown>);
  const props = ((next.properties ?? {}) as Record<string, Record<string, unknown>>) ?? {};
  for (const r of rows) {
    if (r.parentKey) {
      const parent = props[r.parentKey] as { items?: { properties?: Record<string, Record<string, unknown>> } } | undefined;
      const subP = parent?.items?.properties?.[r.name];
      if (!subP) continue;
      subP.description = r.description;
      if (r.scalar) {
        const dv = coerceDefault(r.type, r.defaultStr);
        if (dv === undefined) delete subP.default;
        else subP.default = dv;
      }
    } else {
      const p = props[r.name];
      if (!p) continue;
      p.description = r.description;
      if (r.scalar) {
        const dv = coerceDefault(r.type, r.defaultStr);
        if (dv === undefined) delete p.default;
        else p.default = dv;
      }
    }
  }
  return next;
}

// ---- 内置工具编辑抽屉内容 ----

function BuiltinToolEditor({
  tool,
  agents,
  captureOn,
  onSave,
  onReset,
}: {
  tool: ToolInfo;
  agents: { key: string; name: string }[];
  captureOn: boolean;
  onSave: (patch: { description: string; schema: unknown; agents: string[]; enabled: boolean }) => void;
  onReset: () => void;
}) {
  const trafficGated = TRAFFIC_TOOL_KEYS.has(tool.key) && !captureOn;
  const [description, setDescription] = useState(tool.description);
  const [bound, setBound] = useState<string[]>([...tool.agents]);
  const [enabled, setEnabled] = useState(tool.enabled);
  const [rows, setRows] = useState<ParamRow[]>(() => toRows(tool.schema));

  const toggleAgent = (k: string) => setBound((b) => (b.includes(k) ? b.filter((x) => x !== k) : [...b, k]));
  const setRow = (i: number, patch: Partial<ParamRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="flex flex-col gap-4">
      {trafficGated && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
          流量工具受全局「流量捕获」开关门控:捕获关闭时该工具不会装配进 agent,绑定与启用暂不生效。
        </p>
      )}

      {/* 绑定 + 开关 */}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="grid gap-1.5">
          <label className="text-xs text-slate-500 dark:text-slate-400">绑定 agent</label>
          <div className="flex flex-wrap gap-3">
            {agents.map((a) => (
              <label key={a.key} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={bound.includes(a.key)}
                  disabled={trafficGated}
                  onChange={() => toggleAgent(a.key)}
                  className="h-4 w-4 accent-emerald-600"
                />
                {a.name}
                <span className="font-mono text-xs text-slate-400 dark:text-slate-500">{a.key}</span>
              </label>
            ))}
            {agents.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">暂无 agent</span>}
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onChange={setEnabled} disabled={trafficGated} />
          启用
        </label>
      </div>

      {/* 描述 */}
      <div className="grid gap-1.5">
        <label className="text-xs text-slate-500 dark:text-slate-400">描述(agent 可见的工具说明)</label>
        <textarea className="input resize-none font-mono text-xs" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>

      {/* 参数(结构只读;仅描述/默认可改) */}
      <div className="grid gap-2">
        <label className="text-xs text-slate-500 dark:text-slate-400">
          参数(名称/类型/必填由服务端焊定,仅描述与默认值可改)
        </label>
        {rows.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">无参数。</span>}
        {rows.map((r, i) => (
          <div key={(r.parentKey ?? '') + '.' + r.name} className={r.parentKey ? 'ml-3 grid gap-2 border-l-2 border-slate-200 py-2 pl-3 dark:border-slate-700' : 'grid gap-2 rounded-md border border-slate-200 p-3 dark:border-slate-800'}>
            <div className="flex flex-wrap items-center gap-2">
              {r.parentKey && <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500">↳</span>}
              <span className="font-mono text-sm text-slate-700 dark:text-slate-200">{r.name}</span>
              <span className="rounded bg-slate-100 px-1.5 py-0 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">{r.type || '?'}</span>
              {r.required && (
                <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">必填</span>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-1">
                <label className="text-[11px] text-slate-400 dark:text-slate-500">描述</label>
                <input className="input text-xs" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} />
              </div>
              <div className="grid gap-1">
                <label className="text-[11px] text-slate-400 dark:text-slate-500">默认值</label>
                <input
                  className="input text-xs"
                  placeholder={r.scalar ? '留空=不设默认' : '非标量类型不可设默认'}
                  disabled={!r.scalar}
                  value={r.defaultStr}
                  onChange={(e) => setRow(i, { defaultStr: e.target.value })}
                />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={() => onSave({ description, schema: applyRows(tool.schema, rows), agents: bound, enabled })}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          <Save className="h-3.5 w-3.5" />
          保存
        </button>
        <button
          type="button"
          onClick={onReset}
          title="覆盖为代码默认(描述/参数 schema/绑定),并重新启用"
          className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认
        </button>
        <span className="ml-auto flex items-center gap-1 text-xs text-slate-400 dark:text-slate-500">
          <Search className="h-3 w-3" /> 结构性修改请走恢复默认或代码
        </span>
      </div>
    </div>
  );
}
