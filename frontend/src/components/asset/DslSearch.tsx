import { useState } from 'react';
import { CircleHelp, Search, X } from 'lucide-react';

// components/asset/DslSearch.tsx — 资产 DSL 搜索输入(任务 assets tab 与 T17 资产库共用)。
// 语法提示文案以 server 的 DSL 实现为准(db/asset_dsl.go,已 grep 提取):
// - 字段 = 模糊(LIKE %v%)、== 精确、!= 排除模糊;数值字段支持 > / <(port>8080)
// - 组合:AND / OR(大小写不敏感)+ 括号分组,AND 优先于 OR;裸词 = 全文模糊
// - type(资产类型)与任务域的 task_id 都不是 DSL 字段:前者由类型页签控制(server 有意
//   从字段表排除),后者由调用方拼在请求参数里;company_id/task_id 仅 server 侧可用
// 组件只管输入与提交(onRun 由调用方决定请求拼装),不做防抖与请求。

/** DSL 可搜索字段(名 → 中文说明;数组/数值字段的可用操作符有差异,单独标注)。 */
const DSL_FIELDS: Array<{ name: string; desc: string; ops?: string }> = [
  { name: 'domain', desc: '子域名 / 主机名' },
  { name: 'root_domain', desc: '根域名' },
  { name: 'ip', desc: 'IP 地址' },
  { name: 'url', desc: 'URL(HTTP 服务 / 接口)' },
  { name: 'page_title', desc: '页面标题(别名 title)' },
  { name: 'icp', desc: 'ICP 备案(域名)' },
  { name: 'os', desc: '操作系统(搜索引擎导入)' },
  { name: 'country', desc: '国家' },
  { name: 'city', desc: '城市' },
  { name: 'asn', desc: '自治系统号' },
  { name: 'org', desc: '组织/运营商' },
  { name: 'banner', desc: '服务 Banner' },
  { name: 'note', desc: '人工备注' },
  { name: 'asset_status', desc: '存活状态(alive/offline)' },
  { name: 'importance', desc: '重要性(high/medium/low)' },
  { name: 'source_type', desc: '来源(engine/file/agent/manual)' },
  { name: 'extra.<key>', desc: "extra 任意键,如 extra.cert_issuer=\"Let's Encrypt\"" },
  { name: 'batch', desc: '导入批次精确匹配(created_by_batch)' },
  { name: 'tag', desc: '标签(数组:tag=web 模糊 / tag==web 精确)' },
  { name: 'app_icp', desc: 'ICP 备案(应用)' },
  { name: 'service_name', desc: '服务名' },
  { name: 'service_type', desc: '服务类型(http / other…)' },
  { name: 'app_name', desc: '应用名' },
  { name: 'bundle_id', desc: '应用包名' },
  { name: 'category', desc: '应用分类' },
  { name: 'method', desc: '接口请求方法' },
  { name: 'record_type', desc: 'DNS 记录类型' },
  { name: 'technology', desc: '技术栈(别名 technologies / tech,数组)', ops: '= == !=' },
  { name: 'port', desc: '端口(数值)', ops: '= == != > >= < <=' },
  { name: 'status_code', desc: 'HTTP 状态码(数值,别名 status)', ops: '= == != > >= < <=' },
  { name: 'id', desc: '资产 ID(数值)', ops: '= == != > >= < <=' },
];

interface DslSearchProps {
  value: string;
  onChange: (value: string) => void;
  /** 提交搜索(Enter 或点按钮);入参为当前输入 trim 后的值由调用方自行处理 */
  onRun: (value: string) => void;
  placeholder?: string;
}

/** 资产 DSL 搜索框:受控输入 + Enter/按钮提交 + 语法提示面板。 */
export default function DslSearch({ value, onChange, onRun, placeholder }: DslSearchProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  const hasInput = value.trim() !== '';

  const submit = () => onRun(value.trim());

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            className="input pl-8 pr-8 font-mono text-sm"
            value={value}
            placeholder={placeholder ?? 'DSL 搜索,如 domain=vpn 或 port>8000 AND service_name=ssh'}
            aria-label="资产 DSL 搜索"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
          />
          {hasInput && (
            <button
              type="button"
              aria-label="清空搜索"
              title="清空搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              onClick={() => {
                onChange('');
                onRun('');
              }}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={submit}
          disabled={!hasInput}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          搜索
        </button>
        <button
          type="button"
          aria-label="语法提示"
          aria-expanded={helpOpen}
          title="语法提示"
          className={`rounded-md border p-1.5 ${
            helpOpen
              ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
              : 'border-slate-300 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'
          }`}
          onClick={() => setHelpOpen((v) => !v)}
        >
          <CircleHelp className="h-4 w-4" />
        </button>
      </div>

      {helpOpen && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-800/60">
          <p className="text-slate-500 dark:text-slate-400">
            <code className="font-mono text-emerald-700 dark:text-emerald-400">field=value</code> 模糊匹配 ·{' '}
            <code className="font-mono text-emerald-700 dark:text-emerald-400">field==value</code> 精确匹配 ·{' '}
            <code className="font-mono text-emerald-700 dark:text-emerald-400">field!=value</code> 排除 · 数值字段支持{' '}
            <code className="font-mono text-emerald-700 dark:text-emerald-400">&gt; &gt;= &lt; &lt;=</code>(如 port&gt;8080);
            <code className="font-mono text-emerald-700 dark:text-emerald-400">AND / OR</code> 组合(AND 优先),括号分组;
            裸词为全文模糊。资产类型由上方页签控制,不是 DSL 字段。
          </p>
          <div className="grid max-h-40 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto sm:grid-cols-3">
            {DSL_FIELDS.map((f) => (
              <div key={f.name} className="min-w-0">
                <code className="font-mono text-slate-700 dark:text-slate-200">{f.name}</code>
                <span className="ml-1 text-slate-400 dark:text-slate-500">{f.desc}</span>
                {f.ops && <span className="ml-1 text-slate-400 dark:text-slate-500">({f.ops})</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
