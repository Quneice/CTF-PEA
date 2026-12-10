import { useEffect } from "react";
import { Copy } from "lucide-react";
import { useAssetCredentialsStore } from "@/stores/useAssetCredentialsStore";

export default function CredentialPanel({ assetId }: { assetId: number }) {
  const items = useAssetCredentialsStore((s) => s.items);
  const loading = useAssetCredentialsStore((s) => s.loading);
  const error = useAssetCredentialsStore((s) => s.error);
  const load = useAssetCredentialsStore((s) => s.load);

  useEffect(() => {
    if (assetId > 0) void load({ asset_id: assetId, limit: 200 });
  }, [assetId, load]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
    } catch {
      // clipboard unavailable; the plaintext stays visible for manual copy
    }
  };

  if (loading) return <p className="text-xs text-slate-400">加载凭据中…</p>;
  if (error) return <p className="text-xs text-red-500">{error}</p>;
  if (items.length === 0) return <p className="text-xs text-slate-400">暂无凭据</p>;

  return (
    <ul className="space-y-2 text-sm">
      {items.map((c) => (
        <li key={c.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
              {c.credentialType}
            </span>
            <span className="font-mono text-xs">{c.account || "—"}</span>
            <span className="text-xs text-slate-400">{c.domain || ""}</span>
            <span className="ml-auto text-[10px] text-slate-400">{c.status}</span>
            <button
              type="button"
              title="复制明文密钥"
              aria-label="复制明文密钥"
              onClick={() => void copy(c.secretValue)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 break-all rounded bg-slate-50 px-2 py-1 font-mono text-xs text-slate-700 dark:bg-slate-900 dark:text-slate-300">
            {c.secretValue || "—"}
          </p>
          {c.notes ? <p className="mt-1 text-[10px] text-slate-400">{c.notes}</p> : null}
        </li>
      ))}
    </ul>
  );
}
