import { useState } from 'react';
import { ChevronRight, FolderTree, SearchX } from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import type {
  NdayDocSummary,
  NdayFacetCategory,
  NdayFacets,
  NdayFacetVendor,
} from '@/lib/ndayTypes';

export interface NdayBrowseSidebarProps {
  facets: NdayFacets | null;
  facetsLoading: boolean;
  facetsError: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  onSearch: () => void;
  source: string;
  onSourceChange: (value: string) => void;
  results: NdayDocSummary[];
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onOpen: (id: number) => void;
  loading: boolean;
  error: string | null;
  selectedId?: number;
  onLoadVendor: (category: string, vendor: string) => Promise<NdayDocSummary[]>;
}

const SOURCE_LABEL: Record<string, string> = {
  writeup: '复现文档',
  template: 'nuclei 模板',
};

/** 文档浏览侧栏：无关键字时按分类 → 厂商 → 案例树浏览；有输入时切换为扁平搜索结果。 */
export default function NdayBrowseSidebar(props: NdayBrowseSidebarProps) {
  const searching = props.query.trim() !== '';
  const totalPages = Math.max(1, Math.ceil(props.total / props.pageSize));
  return (
    <aside className="flex min-h-[16rem] flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:min-h-0">
      <div className="flex flex-col gap-2 border-b border-slate-200 p-2 dark:border-slate-800">
        <DebouncedSearch
          value={props.query}
          onChange={props.onQueryChange}
          onSearch={props.onSearch}
          placeholder="搜索 CVE / 产品 / 漏洞关键词"
        />
        <select
          aria-label="来源过滤"
          className="input"
          value={props.source}
          onChange={(e) => props.onSourceChange(e.target.value)}
        >
          <option value="">全部来源</option>
          <option value="writeup">复现文档</option>
          <option value="template">nuclei 模板</option>
        </select>
      </div>

      <nav aria-label="Nday 分类树" className="flex-1 overflow-y-auto p-2">
        {props.error && <p className="px-2 py-1 text-xs text-amber-600 dark:text-amber-400">{props.error}</p>}
        {searching ? (
          <SearchResults {...props} />
        ) : props.facetsLoading && !props.facets ? (
          <p className="p-3 text-sm text-slate-400 dark:text-slate-500">分类加载中…</p>
        ) : props.facetsError ? (
          <p className="p-3 text-sm text-rose-500">{props.facetsError}</p>
        ) : !props.facets || props.facets.categories.length === 0 ? (
          <EmptyState
            icon={FolderTree}
            title="漏洞库还没有可浏览的分类"
            hint="确认根目录已完成索引；无厂商信息的散件文档请用搜索查找。"
          />
        ) : (
          props.facets.categories.map((category) => (
            <CategoryNode
              key={`${category.code}-${category.name}`}
              category={category}
              selectedId={props.selectedId}
              onOpen={props.onOpen}
              onLoadVendor={props.onLoadVendor}
            />
          ))
        )}
      </nav>

      {searching && props.total > 0 && (
        <div className="border-t border-slate-200 p-2 dark:border-slate-800">
          <Pagination page={props.page} totalPages={totalPages} onPage={props.onPage} total={props.total} />
        </div>
      )}
    </aside>
  );
}

function SearchResults(props: NdayBrowseSidebarProps) {
  if (props.loading && props.results.length === 0) {
    return <p className="p-3 text-sm text-slate-400 dark:text-slate-500">搜索中…</p>;
  }
  if (props.results.length === 0) {
    return (
      <EmptyState
        icon={SearchX}
        title="没有匹配的 Nday 文档"
        hint="换一个 CVE / 产品关键词，或清空搜索回到分类浏览。"
      />
    );
  }
  return (
    <div className="flex flex-col gap-0.5">
      {props.results.map((item) => (
        <DocRow
          key={item.id}
          item={item}
          active={props.selectedId === item.id}
          onOpen={props.onOpen}
        />
      ))}
    </div>
  );
}

function DocRow({
  item,
  active,
  onOpen,
}: {
  item: NdayDocSummary;
  active: boolean;
  onOpen: (id: number) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item.id)}
      title={item.title}
      className={`flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors ${
        active
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-sm">{item.title}</span>
        <DocMark item={item} />
      </span>
      <span className="truncate text-[11px] text-slate-400 dark:text-slate-500">
        {item.cve || item.excerpt || SOURCE_LABEL[item.source] || item.source}
      </span>
    </button>
  );
}

/** 文档的生成状态角标：已有 POC 优先，其次展示最近一次生成结果。 */
function DocMark({ item }: { item: NdayDocSummary }) {
  if ((item.poc_count ?? 0) > 0) {
    return (
      <span className="shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
        已生成
      </span>
    );
  }
  const status = item.latest_generation_status;
  if (status === 'queued' || status === 'running') {
    return (
      <span className="shrink-0 rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
        生成中
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="shrink-0 rounded-full bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-400">
        生成失败
      </span>
    );
  }
  if (status === 'ineligible' || status === 'invalid') {
    return (
      <span className="shrink-0 rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
        {status === 'ineligible' ? '不满足' : '校验未过'}
      </span>
    );
  }
  return null;
}

function CategoryNode({
  category,
  selectedId,
  onOpen,
  onLoadVendor,
}: {
  category: NdayFacetCategory;
  selectedId?: number;
  onOpen: (id: number) => void;
  onLoadVendor: (category: string, vendor: string) => Promise<NdayDocSummary[]>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <ChevronRight
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}
        />
        <span className="truncate">
          {category.code && <span className="mr-1 text-xs text-slate-400">{category.code}</span>}
          {category.name}
        </span>
        <span className="ml-auto shrink-0 text-xs text-slate-400">{category.count}</span>
      </button>
      {open && (
        <div className="ml-3 border-l border-slate-200 pl-2 dark:border-slate-800">
          {category.vendors.map((vendor) => (
            <VendorNode
              key={`${vendor.code}-${vendor.name}`}
              category={category}
              vendor={vendor}
              selectedId={selectedId}
              onOpen={onOpen}
              onLoadVendor={onLoadVendor}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function VendorNode({
  category,
  vendor,
  selectedId,
  onOpen,
  onLoadVendor,
}: {
  category: NdayFacetCategory;
  vendor: NdayFacetVendor;
  selectedId?: number;
  onOpen: (id: number) => void;
  onLoadVendor: (category: string, vendor: string) => Promise<NdayDocSummary[]>;
}) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<NdayDocSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    // 每次展开都重新拉取：这样生成/删除 POC 后角标能及时刷新。
    if (!next || loading) return;
    setLoading(true);
    setError(null);
    try {
      setDocs(await onLoadVendor(category.name, vendor.name));
    } catch (e) {
      setError(e instanceof Error ? e.message : '案例加载失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <button
        type="button"
        onClick={() => void toggle()}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <ChevronRight
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}
        />
        <span className="truncate">
          {vendor.code && <span className="mr-1 text-xs text-slate-400">{vendor.code}</span>}
          {vendor.name}
        </span>
        <span className="ml-auto shrink-0 text-xs text-slate-400">{vendor.count}</span>
      </button>
      {open && (
        <div className="ml-3 border-l border-slate-200 pl-2 dark:border-slate-800">
          {loading && <p className="px-2 py-1 text-xs text-slate-400">加载中…</p>}
          {error && <p className="px-2 py-1 text-xs text-rose-500">{error}</p>}
          {docs?.map((item) => (
            <DocRow key={item.id} item={item} active={selectedId === item.id} onOpen={onOpen} />
          ))}
          {docs && docs.length === 0 && !loading && (
            <p className="px-2 py-1 text-xs text-slate-400">该厂商下没有可浏览的文档</p>
          )}
          {docs && docs.length > 0 && vendor.count > docs.length && (
            <p className="px-2 py-1 text-[11px] text-amber-600 dark:text-amber-400">
              仅显示前 {docs.length} 条，请用搜索查找其余案例
            </p>
          )}
        </div>
      )}
    </div>
  );
}
