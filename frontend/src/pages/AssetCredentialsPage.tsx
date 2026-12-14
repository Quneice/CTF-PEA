import { useEffect, useMemo, useState } from "react";
import { Copy, RefreshCw, Search } from "lucide-react";
import EmptyState from "@/components/common/EmptyState";
import ResizableTable from "@/components/common/ResizableTable";
import { useAssetCredentialsStore } from "@/stores/useAssetCredentialsStore";

export default function AssetCredentialsPage() {
  const items = useAssetCredentialsStore((s) => s.items);
  const loading = useAssetCredentialsStore((s) => s.loading);
  const error = useAssetCredentialsStore((s) => s.error);
  const load = useAssetCredentialsStore((s) => s.load);
  const [query, setQuery] = useState("");

  useEffect(() => {
    void load({ limit: 200 });
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((c) =>
      [c.account, c.domain, c.credentialType, c.notes].some((v) => (v ?? "").toLowerCase().includes(q)),
    );
  }, [items, query]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
    } catch {
      // plaintext remains visible for manual copy
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">凭据库</h1>
        <span className="text-xs text-slate-400">明文存储，供授权测试复用与手动验证</span>
        <label className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-slate-400" />
          <input
            aria-label="搜索凭据"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="账号 / 域名 / 类型"
            className="w-56 rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
        <button
          type="button"
          onClick={() => void load({ limit: 200 })}
          className="rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          title="刷新"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </header>
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-400">
        凭据为明文敏感数据，仅限授权范围内的手动测试与复用；请勿外传。
      </p>
      {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/40">{error}</p> : null}
      {loading && items.length === 0 ? (
        <div className="h-40 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : filtered.length === 0 ? (
        <EmptyState title="暂无凭据" hint="AI 从 insert_assets.auth / 情报中提取的凭据会自动进入这里。" />
      ) : (
        <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <ResizableTable tableId="asset-credentials" className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900">
              <tr>
                <th className="px-3 py-2">类型</th>
                <th className="px-3 py-2">账号</th>
                <th className="px-3 py-2">域名/目标</th>
                <th className="px-3 py-2">明文密钥</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">来源</th>
                <th className="px-3 py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2 text-xs">{c.credentialType}</td>
                  <td className="px-3 py-2 font-mono text-xs">{c.account || "—"}</td>
                  <td className="px-3 py-2 font-mono text-xs">{c.domain || "—"}</td>
                  <td className="break-all px-3 py-2 font-mono text-xs text-slate-700 dark:text-slate-300">
                    {c.secretValue || "—"}
                  </td>
                  <td className="px-3 py-2 text-xs">{c.status}</td>
                  <td className="px-3 py-2 text-xs text-slate-400">{c.source || "—"}</td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => void copy(c.secretValue)}
                      aria-label={`复制 ${c.account || c.id} 的密钥`}
                      title="复制明文密钥"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableTable>
        </div>
      )}
    </div>
  );
}
