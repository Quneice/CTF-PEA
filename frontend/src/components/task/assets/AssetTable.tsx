import type { ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import ResizableTable from '@/components/common/ResizableTable';
import { formatBytes } from '@/lib/formatters';
import type { Asset, AssetKind } from '@/lib/types';
import { assetSourceLabel } from '@/stores/useTaskAssetsStore';

// components/task/assets/AssetTable.tsx — 六类资产表格(AssetsTab 拆分,T17 资产库可参照列语义)。
// 列语义对照 up:assets-tab.tsx(6997a46)六个 TabsContent:
// - root_domain:域名 / ICP;ip:IP / C段 / 绑定域名 / 开放端口;subdomain:子域名 / 根域名 / 记录
// - app:应用 / URL / 分类 / 标题 / 技术;service:地址 / 域名 / IP / 端口 / 状态码 / 标题 / 大小 / 技术
// - endpoint:方法徽章 / URL / 参数;每行尾列「来源」(taskSource 标签)+ 解绑操作

function assetLabel(asset: Asset): string {
  const first = (...values: Array<string | undefined>): string => values.find((v) => v?.trim()) ?? `#${asset.id}`;
  switch (asset.kind) {
    case 'root_domain':
    case 'subdomain':
      return first(asset.domain);
    case 'ip':
      return first(asset.ip);
    case 'app':
      return first(asset.appName, asset.url);
    case 'service': {
      const host = asset.ip || asset.domain || '';
      const address = [host, asset.port].filter((v) => v !== undefined && v !== '').join(':');
      return first(asset.url, address, asset.serviceName);
    }
    case 'endpoint':
      return first([asset.method, asset.url].filter(Boolean).join(' '));
  }
}

/** 解绑确认/aria 用的资产展示名(供 AssetsTab 复用)。 */
export function assetDisplayName(asset: Asset): string {
  return assetLabel(asset);
}

function SourceCell({ asset }: { asset: Asset }) {
  const source = asset.taskSource || 'legacy';
  const summary = asset.taskSourceSummary || '无来源说明';
  const nodeId = asset.taskSourceNodeId;
  return (
    <span
      title={`${assetSourceLabel(source)}\n${summary}${nodeId ? `\n节点 #${nodeId}` : ''}`}
      className="max-w-28 shrink-0 cursor-help truncate rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400"
    >
      {assetSourceLabel(source)}
    </span>
  );
}

/** 运营列:在线/活跃度/内外网 + 权限/据点/路径计数(紧凑展示)。 */
function OpsCell({ asset }: { asset: Asset }) {
  const bits: string[] = [];
  if (asset.onlineStatus) bits.push(asset.onlineStatus);
  if (asset.activityLevel) bits.push(asset.activityLevel);
  if (asset.networkPosition && asset.networkPosition !== "unknown") bits.push(asset.networkPosition);
  if (asset.privilegeCount) bits.push(`P${asset.privilegeCount}`);
  if (asset.footholdCount) bits.push(`F${asset.footholdCount}`);
  if (asset.accessPathCount) bits.push(`A${asset.accessPathCount}`);
  if (bits.length === 0) return <Cell>{DASH}</Cell>;
  return (
    <Cell>
      <span className="whitespace-nowrap text-[10px] text-slate-500 dark:text-slate-400">{bits.join(" · ")}</span>
    </Cell>
  );
}

const METHOD_COLOR: Record<string, string> = {
  DELETE: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-400',
  GET: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400',
  HEAD: 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-400',
  OPTIONS: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  PATCH: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-400',
  POST: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-400',
  PUT: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400',
};

function MethodBadge({ method }: { method: string }) {
  const normalized = method.toUpperCase();
  return (
    <span
      className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none ${METHOD_COLOR[normalized] ?? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}
    >
      {normalized || '—'}
    </span>
  );
}

function statusTone(code: number): string {
  if (code >= 500) return 'text-red-500';
  if (code >= 400) return 'text-amber-500';
  if (code >= 300) return 'text-blue-500';
  if (code >= 200) return 'text-emerald-500';
  return 'text-slate-500 dark:text-slate-400';
}

function Chips({ items, mono }: { items: string[]; mono?: boolean }) {
  const clean = items.filter(Boolean);
  if (clean.length === 0) return <span className="text-xs text-slate-400 dark:text-slate-500">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {clean.map((item, index) => (
        <span
          key={`${item}-${index}`}
          className={`rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300 ${mono ? 'font-mono' : ''}`}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

function Cell({ children, mono, title, truncateClass }: { children: ReactNode; mono?: boolean; title?: string; truncateClass?: string }) {
  return (
    <td title={title} className={`px-2.5 py-2 text-xs ${mono ? 'font-mono' : ''} ${truncateClass ?? ''}`}>
      {children}
    </td>
  );
}

const DASH = <span className="text-slate-400 dark:text-slate-500">—</span>;

/** 每种类型的列定义(列头 + 行单元格)。 */
function columnsFor(kind: AssetKind, onRemove: (asset: Asset) => void, removing: boolean): { head: string[]; row: (asset: Asset) => ReactNode } {
  const removeButton = (asset: Asset) => (
    <td className="w-14 px-2.5 py-2">
      <button
        type="button"
        aria-label={`解绑 ${assetLabel(asset)}`}
        title="从任务解绑"
        disabled={removing}
        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-500 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800"
        onClick={() => onRemove(asset)}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </td>
  );
  switch (kind) {
    case 'root_domain':
      return {
        head: ['域名', 'ICP', '运营', '来源', ''],
        row: (a) => (
          <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
            <Cell mono>{a.domain || DASH}</Cell>
            <Cell>{a.icp || DASH}</Cell>
            <OpsCell asset={a} />
            <Cell>
              <SourceCell asset={a} />
            </Cell>
            {removeButton(a)}
          </tr>
        ),
      };
    case 'ip':
      return {
        head: ['IP', 'C 段', '绑定域名', '开放端口', '运营', '来源', ''],
        row: (a) => (
          <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
            <Cell mono>{a.ip || DASH}</Cell>
            <Cell mono>{a.cSegment || DASH}</Cell>
            <Cell>
              <Chips items={a.boundDomains ?? []} mono />
            </Cell>
            <Cell>
              <Chips items={(a.openPorts ?? []).map((p) => (p.service ? `${p.port}/${p.service}` : String(p.port)))} mono />
            </Cell>
            <OpsCell asset={a} />
            <Cell>
              <SourceCell asset={a} />
            </Cell>
            {removeButton(a)}
          </tr>
        ),
      };
    case 'subdomain':
      return {
        head: ['子域名', '根域名', '记录类型', '记录值', '运营', '来源', ''],
        row: (a) => (
          <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
            <Cell mono>{a.domain || DASH}</Cell>
            <Cell mono>{a.rootDomain || DASH}</Cell>
            <Cell>{a.recordType || DASH}</Cell>
            <Cell mono title={Array.isArray(a.recordValue) ? a.recordValue.join(', ') : a.recordValue} truncateClass="[overflow-wrap:anywhere]">
              {(Array.isArray(a.recordValue) ? a.recordValue.join(', ') : a.recordValue) || DASH}
            </Cell>
            <OpsCell asset={a} />
            <Cell>
              <SourceCell asset={a} />
            </Cell>
            {removeButton(a)}
          </tr>
        ),
      };
    case 'app':
      return {
        head: ['应用', 'URL', '分类', '页面标题', '技术', '运营', '来源', ''],
        row: (a) => (
          <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
            <Cell truncateClass="[overflow-wrap:anywhere]">{a.appName || DASH}</Cell>
            <Cell mono title={a.url} truncateClass="[overflow-wrap:anywhere]">
              {a.url || DASH}
            </Cell>
            <Cell>{a.category || DASH}</Cell>
            <Cell truncateClass="[overflow-wrap:anywhere]">{a.pageTitle || DASH}</Cell>
            <Cell>
              <Chips items={a.technologies ?? []} />
            </Cell>
            <OpsCell asset={a} />
            <Cell>
              <SourceCell asset={a} />
            </Cell>
            {removeButton(a)}
          </tr>
        ),
      };
    case 'service':
      return {
        head: ['地址', '域名', 'IP', '端口', '状态码', '页面标题', '大小', '技术', '运营', '来源', ''],
        row: (a) => {
          const isHttp = a.serviceType === 'http';
          const address = isHttp ? a.url || '' : a.serviceName || [a.ip || a.domain, a.port].filter(Boolean).join(':');
          return (
            <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
              <Cell mono title={address} truncateClass="[overflow-wrap:anywhere]">
                {address || DASH}
              </Cell>
              <Cell mono title={a.domain} truncateClass="[overflow-wrap:anywhere]">
                {a.domain || DASH}
              </Cell>
              <Cell mono>{a.ip || DASH}</Cell>
              <Cell mono>{a.port ?? DASH}</Cell>
              <Cell mono>
                {a.statusCode != null ? (
                  <span className={`font-semibold tabular-nums ${statusTone(a.statusCode)}`}>{a.statusCode}</span>
                ) : (
                  DASH
                )}
              </Cell>
              <Cell truncateClass="[overflow-wrap:anywhere]">{a.pageTitle || DASH}</Cell>
              <Cell mono>{a.contentLength != null && a.contentLength > 0 ? formatBytes(a.contentLength) : DASH}</Cell>
              <Cell>
                <Chips items={a.technologies ?? []} />
              </Cell>
              <OpsCell asset={a} />
              <Cell>
                <SourceCell asset={a} />
              </Cell>
              {removeButton(a)}
            </tr>
          );
        },
      };
    case 'endpoint':
      return {
        head: ['方法', 'URL', '参数', '运营', '来源', ''],
        row: (a) => (
          <tr key={a.id} className="border-t border-slate-100 dark:border-slate-800">
            <Cell>
              <MethodBadge method={a.method || ''} />
            </Cell>
            <Cell mono title={a.url} truncateClass="[overflow-wrap:anywhere]">
              {a.url || DASH}
            </Cell>
            <Cell>
              <Chips
                items={(a.params ?? []).map((p) => {
                  const name = p.name ? String(p.name) : '';
                  const location = p.location ?? p.in ?? '?';
                  return name ? `${name}(${String(location)})` : '?';
                })}
                mono
              />
            </Cell>
            <OpsCell asset={a} />
            <Cell>
              <SourceCell asset={a} />
            </Cell>
            {removeButton(a)}
          </tr>
        ),
      };
  }
}

interface AssetTableProps {
  kind: AssetKind;
  assets: Asset[];
  loading: boolean;
  /** 已生效的 DSL(空态文案区分「无数据」与「无匹配」) */
  appliedDsl: boolean;
  removing: boolean;
  onRemove: (asset: Asset) => void;
}

/** 六类资产表格:列随类型切换,加载/空态内联。 */
export default function AssetTable({ kind, assets, loading, appliedDsl, removing, onRemove }: AssetTableProps) {
  const { head, row } = columnsFor(kind, onRemove, removing);
  const emptyHint = appliedDsl ? '调整 DSL 条件,或清空搜索回看全部。' : '推进任务探索,或用「批量导入范围」「绑定已有资产」补齐目标。';
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <ResizableTable
        tableId={`assets:${kind}`}
        className="w-full min-w-max border-collapse text-left"
      >
        <thead>
          <tr className="border-b border-slate-200 dark:border-slate-800">
            {head.map((h, i) => (
              <th key={`${h}-${i}`} className="px-2.5 py-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={head.length} className="py-14 text-center text-sm text-slate-500 dark:text-slate-400">
                加载中…
              </td>
            </tr>
          ) : assets.length > 0 ? (
            assets.map((asset) => row(asset))
          ) : (
            <tr>
              <td colSpan={head.length} className="py-4">
                <EmptyState title={appliedDsl ? '没有匹配的资产' : '暂无资产'} hint={emptyHint} />
              </td>
            </tr>
          )}
        </tbody>
      </ResizableTable>
    </div>
  );
}
