import { useEffect, useState } from "react";
import Drawer from "@/components/common/Drawer";
import Tabs from "@/components/common/Tabs";
import { useAsset360Store } from "@/stores/useAsset360Store";
import { useAssetCategoriesStore } from "@/stores/useAssetCategoriesStore";
import AccessPathPanel from "./AccessPathPanel";
import AssetCategoryEditor from "./AssetCategoryEditor";
import AssetStatusBadge from "./AssetStatusBadge";
import AssetStatusPanel from "./AssetStatusPanel";
import AttackTimeline from "./AttackTimeline";
import CredentialPanel from "./CredentialPanel";
import DnsTlsPanel from "./DnsTlsPanel";
import { intelTypeLabel } from "@/lib/intelTypes";
import PrivilegeFootholdPanel from "./PrivilegeFootholdPanel";

const TABS = [
  { key: "overview", label: "概览" },
  { key: "status", label: "状态" },
  { key: "dns", label: "DNS/TLS" },
  { key: "categories", label: "分类" },
  { key: "paths", label: "路径" },
  { key: "creds", label: "凭据权限据点" },
  { key: "intel", label: "情报" },
  { key: "timeline", label: "时间线" },
  { key: "relations", label: "关系" },
];

function assetLabel(asset?: { id: number; ip?: string; domain?: string; url?: string; appName?: string; serviceName?: string }) {
  if (!asset) return "";
  return asset.ip || asset.domain || asset.url || asset.appName || asset.serviceName || `#${asset.id}`;
}

export default function Asset360Drawer({
  assetId,
  open,
  onClose,
}: {
  assetId: number | null;
  open: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("overview");
  const data = useAsset360Store((s) => s.data);
  const loading = useAsset360Store((s) => s.loading);
  const error = useAsset360Store((s) => s.error);
  const loadedId = useAsset360Store((s) => s.assetId);
  const load = useAsset360Store((s) => s.load);
  const catalog = useAssetCategoriesStore((s) => s.catalog);
  const loadCatalog = useAssetCategoriesStore((s) => s.loadCatalog);

  useEffect(() => {
    if (!open || !assetId || assetId <= 0) return;
    // Only fetch when the drawer points at a different asset. A failed load sets
    // loadedId but leaves data null; retrying on (!data && !loading) would loop.
    if (loadedId !== assetId) void load(assetId);
  }, [open, assetId, loadedId, load]);

  useEffect(() => {
    if (tab === "categories" && catalog.length === 0) void loadCatalog();
  }, [tab, catalog.length, loadCatalog]);

  const asset = data?.asset;
  const reload = () => {
    if (assetId) void load(assetId);
  };

  return (
    <Drawer open={open} onClose={onClose} title={`资产 360 · ${assetLabel(asset)}`} width="72rem">
      {loading && !data ? (
        <div className="h-40 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : error ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      ) : !data || !asset ? (
        <p className="text-sm text-slate-400">暂无数据</p>
      ) : (
        <div className="space-y-3">
          <Tabs tabs={TABS} active={tab} onChange={setTab} />
          {tab === "overview" && (
            <section className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <AssetStatusBadge status={asset.onlineStatus} />
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] dark:bg-slate-800">{asset.detailKind ?? asset.kind}</span>
                <span className="text-xs text-slate-500">
                  活跃度 {asset.activityLevel ?? "unknown"} · {asset.activityScore ?? 0} 分
                </span>
                <span className="text-xs text-slate-500">网络位置 {asset.networkPosition ?? "unknown"}</span>
              </div>
              <div className="flex flex-wrap gap-2 text-[10px]">
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
                  权限 {asset.privilegeCount ?? 0}
                </span>
                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300">
                  据点 {asset.footholdCount ?? 0}
                </span>
                <span className="rounded bg-violet-100 px-1.5 py-0.5 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300">
                  路径 {asset.accessPathCount ?? 0}
                </span>
                {data.categories.map((c) => (
                  <span key={c.id} className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300">
                    {c.name}
                  </span>
                ))}
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                {Object.entries(data.details ?? {}).map(([kind, detail]) =>
                  detail ? (
                    <div key={kind} className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
                      <h4 className="mb-1 text-xs font-semibold text-slate-500">{kind}</h4>
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px] text-slate-600 dark:text-slate-300">
                        {JSON.stringify(detail, null, 2)}
                      </pre>
                    </div>
                  ) : null,
                )}
              </div>
            </section>
          )}
          {tab === "status" && assetId ? (
            <AssetStatusPanel assetId={assetId} status={data.status} onSaved={reload} />
          ) : null}
          {tab === "dns" && <DnsTlsPanel dns={data.dns} tls={data.tls} />}
          {tab === "categories" && assetId ? (
            <AssetCategoryEditor
              assetId={assetId}
              categories={data.categories}
              catalog={catalog}
              onSaved={reload}
            />
          ) : null}
          {tab === "paths" && <AccessPathPanel paths={data.accessPaths} />}
          {tab === "creds" && assetId ? (
            <div className="space-y-4">
              <CredentialPanel assetId={assetId} />
              <PrivilegeFootholdPanel privileges={data.privileges} footholds={data.footholds} />
            </div>
          ) : null}
          {tab === "intel" && (
            <section className="space-y-2 text-sm">
              {data.intel.length === 0 ? (
                <p className="text-xs text-slate-400">暂无情报</p>
              ) : (
                data.intel.map((it) => (
                  <div key={it.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] dark:bg-slate-800">{intelTypeLabel(it.intelType)}</span>
                      <span className="font-medium">{it.title}</span>
                      <span className="ml-auto text-[10px] text-slate-400">{it.confidence}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{it.value}</p>
                  </div>
                ))
              )}
            </section>
          )}
          {tab === "timeline" && <AttackTimeline steps={data.attackSteps} />}
          {tab === "relations" && (
            <section className="space-y-2 text-sm">
              {data.relations.length === 0 ? (
                <p className="text-xs text-slate-400">暂无关系</p>
              ) : (
                data.relations.map((r) => (
                  <div key={r.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-800">
                    <span className="font-mono">#{r.srcAssetId}</span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] dark:bg-slate-800">{r.relationType}</span>
                    <span className="font-mono">#{r.dstAssetId}</span>
                    <span className="ml-auto text-slate-400">{r.confidence}</span>
                  </div>
                ))
              )}
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
