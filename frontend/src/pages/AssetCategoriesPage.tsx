import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import EmptyState from "@/components/common/EmptyState";
import { createAssetCategory } from "@/lib/api";
import type { AssetCategory } from "@/lib/types";
import { useAssetCategoriesStore } from "@/stores/useAssetCategoriesStore";
import { useToastStore } from "@/stores/useToastStore";

function ordered(categories: AssetCategory[], parentId?: number, depth = 0): Array<AssetCategory & { depth: number }> {
  const children = categories.filter((c) => (c.parentId ?? 0) === (parentId ?? 0));
  const out: Array<AssetCategory & { depth: number }> = [];
  for (const c of children.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)) {
    out.push({ ...c, depth });
    out.push(...ordered(categories, c.id, depth + 1));
  }
  return out;
}

export default function AssetCategoriesPage() {
  const catalog = useAssetCategoriesStore((s) => s.catalog);
  const loading = useAssetCategoriesStore((s) => s.loading);
  const error = useAssetCategoriesStore((s) => s.error);
  const loadCatalog = useAssetCategoriesStore((s) => s.loadCatalog);
  const push = useToastStore((s) => s.push);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const tree = useMemo(() => ordered(catalog), [catalog]);

  const create = async () => {
    if (!code.trim() || !name.trim()) return;
    try {
      await createAssetCategory({ code: code.trim(), name: name.trim(), category_type: "business_system" });
      setCode("");
      setName("");
      await loadCatalog();
      push("分类已创建", "success");
    } catch (err) {
      push(err instanceof Error ? err.message : "创建分类失败", "error");
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">资产分类</h1>
        <span className="text-xs text-slate-400">OA / ERP / VPN / 网络设备等业务分类</span>
        <button
          type="button"
          onClick={() => void loadCatalog()}
          className="ml-auto rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          title="刷新"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </header>
      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-2 dark:border-slate-800">
        <label className="text-xs text-slate-500">
          Code
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="mt-1 block w-32 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
        <label className="text-xs text-slate-500">
          名称
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 block w-40 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
        <button
          type="button"
          onClick={() => void create()}
          disabled={!code.trim() || !name.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" /> 新建
        </button>
      </div>
      {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/40">{error}</p> : null}
      {loading && catalog.length === 0 ? (
        <div className="h-40 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : tree.length === 0 ? (
        <EmptyState title="暂无分类" hint="新建业务分类后可在资产 360 和列表筛选中使用。" />
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
          {tree.map((c) => (
            <li key={c.id} className="flex items-center gap-2 px-3 py-1.5" style={{ paddingLeft: `${12 + c.depth * 18}px` }}>
              <span className="font-medium">{c.name}</span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800">{c.code}</span>
              <span className="text-[10px] text-slate-400">{c.categoryType}</span>
              {!c.enabled ? <span className="text-[10px] text-red-500">停用</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
