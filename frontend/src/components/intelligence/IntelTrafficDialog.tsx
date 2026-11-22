// components/intelligence/IntelTrafficDialog.tsx — 情报关联流量轻量查看。
// 语义对照 up:web/src/components/credential-content.tsx CredentialTrafficViewer(6997a46):
// GET /api/{tasks|assets}/{id}/intelligence/{intelID}/traffic/{trafficID} → {reference,req,resp,unavailable}
// reference 是已核对引用(URL/method/status/片段),原始流量仍在抓包库时可看完整 req/resp;
// unavailable=true(原始流量已删除/服务未连)时只展示保存的片段。
// 注意:这是按 intelligence 端点组织的轻量查看,不复用 CapturedTrafficViewer(按 findingId 组织)。
import { useEffect } from "react";
import { useIntelligenceStore } from "../../stores/useIntelligenceStore";
import CodeBlock from "../common/CodeBlock";
import Modal from "../common/Modal";

interface IntelTrafficDialogProps {
  intelId: number;
  trafficId: string | null;
  onClose: () => void;
}

export default function IntelTrafficDialog({ intelId, trafficId, onClose }: IntelTrafficDialogProps) {
  const traffic = useIntelligenceStore((s) => s.traffic);
  const trafficLoading = useIntelligenceStore((s) => s.trafficLoading);
  const trafficError = useIntelligenceStore((s) => s.trafficError);
  const loadTraffic = useIntelligenceStore((s) => s.loadTraffic);
  const closeTraffic = useIntelligenceStore((s) => s.closeTraffic);

  useEffect(() => {
    if (trafficId) void loadTraffic(intelId, trafficId);
    return () => closeTraffic();
  }, [intelId, trafficId, loadTraffic, closeTraffic]);

  const ref = traffic?.reference ?? null;
  return (
    <Modal open={trafficId != null} onClose={onClose} title="关联流量" width="56rem">
      {trafficError ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {trafficError}
        </p>
      ) : trafficLoading ? (
        <div className="h-48 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : traffic && ref ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono">
              {ref.method} {ref.status > 0 ? `· HTTP ${ref.status}` : ""}
            </span>
            <span>{ref.side === "request" ? "请求侧命中" : "响应侧命中"}</span>
            <span className="break-all font-mono">{ref.url}</span>
          </div>
          <div>
            <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">已核对片段</p>
            <CodeBlock code={ref.excerpt || "(空)"} language="http" maxHeight="12rem" />
          </div>
          {traffic.unavailable ? (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
              原始流量已从抓包库删除(或流量服务未启用),仅能查看上方保存的片段。
            </p>
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="min-w-0">
                <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">请求 Request</p>
                <CodeBlock code={traffic.req || "(空)"} language="http" maxHeight="20rem" />
              </div>
              <div className="min-w-0">
                <p className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">响应 Response</p>
                <CodeBlock code={traffic.resp || "(空)"} language="http" maxHeight="20rem" />
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">暂无数据</p>
      )}
    </Modal>
  );
}
