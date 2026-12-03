import { useState } from "react";
import { Save } from "lucide-react";
import { patchAssetAnnotation } from "@/lib/api";
import type { Asset, AssetAnnotationPatch } from "@/lib/types";
import { useToastStore } from "@/stores/useToastStore";

// 资产详情抽屉增强区块(设计 §11):结构化字段 / 人工标注 / 来源批次。
// 标注保存走 PATCH /api/assets/{id}:字段语义 null=不改、空串=清除;只有用户
// 碰过的字段才进 payload,未碰的显式传 null。

function KV({ k, v }: { k: string; v: string | undefined | null }) {
  return (
    <>
      <dt className="text-slate-400 dark:text-slate-500">{k}</dt>
      <dd className="break-all font-mono text-slate-600 dark:text-slate-300">{v || "—"}</dd>
    </>
  );
}

/** extra kv 平铺:值为对象/数组时 JSON 序列化截断 200 字符。 */
function ExtraKV({ extra }: { extra?: Record<string, unknown> }) {
  const entries = Object.entries(extra ?? {});
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map(([k, v]) => {
        let text: string;
        if (typeof v === "string") text = v;
        else if (v == null) text = "";
        else text = JSON.stringify(v);
        if (text.length > 200) text = text.slice(0, 200) + "…";
        return <KV key={k} k={k} v={text} />;
      })}
    </>
  );
}

const SOURCE_TYPE_LABEL: Record<string, string> = {
  engine: "搜索引擎",
  file: "文件导入",
  agent: "AI 任务",
  manual: "手动登记",
};

export default function AssetDetailSections({ asset, onSaved }: { asset: Asset; onSaved?: () => void }) {
  const push = useToastStore((s) => s.push);
  const [note, setNote] = useState(asset.note ?? "");
  const [tagsText, setTagsText] = useState((asset.tags ?? []).join(", "));
  const [importance, setImportance] = useState<string>(asset.importance ?? "");
  const [assetStatus, setAssetStatus] = useState<string>(asset.assetStatus ?? "");
  const [saving, setSaving] = useState(false);

  const touched = {
    note: note !== (asset.note ?? ""),
    tags: tagsText !== (asset.tags ?? []).join(", "),
    importance: importance !== (asset.importance ?? ""),
    status: assetStatus !== (asset.assetStatus ?? ""),
  };
  const hasAnnotation = Boolean(asset.note || (asset.tags ?? []).length > 0 || asset.importance || asset.assetStatus);

  const handleSave = async () => {
    const patch: AssetAnnotationPatch = {
      note: touched.note ? note : null,
      tags: touched.tags ? tagsText.split(",").map((t) => t.trim()).filter(Boolean) : null,
      importance: touched.importance ? (importance as AssetAnnotationPatch["importance"]) : null,
      assetStatus: touched.status ? (assetStatus as AssetAnnotationPatch["assetStatus"]) : null,
    };
    setSaving(true);
    try {
      await patchAssetAnnotation(asset.id, patch);
      push("标注已保存", "success");
      onSaved?.();
    } catch (e) {
      push(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* 结构化字段区 */}
      <details open className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
        <summary className="cursor-pointer text-slate-500 dark:text-slate-400">结构化字段</summary>
        <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
          <KV k="OS" v={asset.os} />
          <KV k="国家" v={asset.country} />
          <KV k="城市" v={asset.city} />
          <KV k="ASN" v={asset.asn} />
          <KV k="组织/运营商" v={asset.org} />
          <KV k="Banner" v={asset.banner} />
          <ExtraKV extra={asset.extra} />
        </dl>
      </details>

      {/* 人工标注区 */}
      <div className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-slate-500 dark:text-slate-400">人工标注</span>
          {!hasAnnotation && <span className="text-[10px] text-slate-400 dark:text-slate-600">未标注</span>}
        </div>
        <div className="space-y-2">
          <label className="block">
            <span className="text-slate-400 dark:text-slate-500">备注</span>
            <textarea
              aria-label="备注"
              rows={2}
              className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label className="block">
            <span className="text-slate-400 dark:text-slate-500">标签(逗号分隔)</span>
            <input
              aria-label="标签(逗号分隔)"
              className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 font-mono dark:border-slate-700 dark:bg-slate-900"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="web, edge"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-slate-400 dark:text-slate-500">重要性</span>
              <select
                aria-label="重要性"
                className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
                value={importance}
                onChange={(e) => setImportance(e.target.value)}
              >
                <option value="">未设置</option>
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
            </label>
            <label className="block">
              <span className="text-slate-400 dark:text-slate-500">存活状态</span>
              <select
                aria-label="存活状态"
                className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
                value={assetStatus}
                onChange={(e) => setAssetStatus(e.target.value)}
              >
                <option value="">未设置</option>
                <option value="alive">存活</option>
                <option value="offline">疑似下线</option>
              </select>
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-500 disabled:opacity-50"
              disabled={saving || !(touched.note || touched.tags || touched.importance || touched.status)}
              onClick={() => void handleSave()}
            >
              <Save className="h-3.5 w-3.5" />
              保存标注
            </button>
          </div>
        </div>
      </div>

      {/* 来源区 */}
      <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
        <dt className="text-slate-400 dark:text-slate-500">来源</dt>
        <dd className="text-slate-600 dark:text-slate-300">{SOURCE_TYPE_LABEL[asset.sourceType ?? ""] ?? "—"}</dd>
        <dt className="text-slate-400 dark:text-slate-500">批次</dt>
        <dd className="break-all font-mono text-slate-600 dark:text-slate-300">{asset.batchId || "—"}</dd>
        <dt className="text-slate-400 dark:text-slate-500">来源详情</dt>
        <dd className="break-all font-mono text-slate-600 dark:text-slate-300">
          {asset.sourceDetail && Object.keys(asset.sourceDetail).length > 0 ? JSON.stringify(asset.sourceDetail) : "—"}
        </dd>
      </dl>
    </div>
  );
}
