import { useEffect, useState } from "react";
import type { AssetCategory } from "@/lib/types";
import { useAssetCategoriesStore } from "@/stores/useAssetCategoriesStore";

export default function AssetCategoryEditor({
  assetId,
  categories,
  catalog,
  onSaved,
}: {
  assetId: number;
  categories: AssetCategory[];
  catalog: AssetCategory[];
  onSaved?: () => void;
}) {
  const saveForAsset = useAssetCategoriesStore((s) => s.saveForAsset);
  const saving = useAssetCategoriesStore((s) => s.saving);
  const [selected, setSelected] = useState<number[]>(categories.map((c) => c.id));

  useEffect(() => {
    setSelected(categories.map((c) => c.id));
  }, [categories]);

  const toggle = (id: number) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <section className="space-y-3 text-sm">
      <p className="text-xs text-slate-500 dark:text-slate-400">
        分类用于 OA / ERP / VPN / 网络设备等业务筛选；保存为覆盖式。
      </p>
      <div className="grid max-h-64 grid-cols-2 gap-1 overflow-auto rounded-lg border border-slate-200 p-2 dark:border-slate-800">
        {catalog.map((c) => (
          <label key={c.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-xs">
            <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} />
            <span>{c.name}</span>
            <span className="text-[10px] text-slate-400">{c.code}</span>
          </label>
        ))}
        {catalog.length === 0 ? <p className="text-xs text-slate-400">暂无分类目录</p> : null}
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          if (await saveForAsset(assetId, selected)) onSaved?.();
        }}
        className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {saving ? "保存中…" : "保存分类"}
      </button>
    </section>
  );
}
