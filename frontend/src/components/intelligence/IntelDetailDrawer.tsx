// components/intelligence/IntelDetailDrawer.tsx — 情报详情抽屉。
// 语义对照 up:web/src/components/intelligence-panel.tsx 的详情 Dialog(6997a46):
// - status Select(task 域且非继承可改;PATCH /api/tasks/{id}/intelligence/{intelID})
// - 凭据解析载荷:账号卡片(用户名/密码/Token/Cookie/端点/协议)+ 关联流量列表
//   (点开走 IntelTrafficDialog,轻量查看 reference 片段 + 原始 req/resp)
// - 凭据重试:task 域 + 非继承 + Agent 已启用 + state 非 queued/processing
// - 证据原文 / 资产 / 时间 / 会话锚点(任务域跳 ?tab=sessions)
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { useToastStore } from "../../stores/useToastStore";
import { useIntelligenceStore, type IntelligenceSource } from "../../stores/useIntelligenceStore";
import type { CredentialAccount, IntelligenceItem } from "../../lib/types";
import CodeBlock from "../common/CodeBlock";
import Drawer from "../common/Drawer";
import Select from "../common/Select";
import {
  INTEL_STATUS_LABELS,
  confidenceLabel,
  credentialStateLabel,
  kindBadgeClass,
  kindLabel,
  statusBadgeClass,
  statusLabel,
} from "./labels";

interface IntelDetailDrawerProps {
  item: IntelligenceItem | null;
  source: IntelligenceSource;
  agentEnabled: boolean;
  /** 打开关联流量查看器(弹层由 IntelligencePanel 承载) */
  onTraffic: (trafficId: string) => void;
  onClose: () => void;
}

const ACCOUNT_FIELDS: { key: keyof CredentialAccount; label: string; cls: string }[] = [
  { key: "username", label: "用户名", cls: "border-sky-300 text-sky-700 dark:border-sky-700 dark:text-sky-300" },
  { key: "password", label: "密码", cls: "border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300" },
  { key: "token", label: "Token", cls: "border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-300" },
  { key: "cookie", label: "Cookie", cls: "border-violet-300 text-violet-700 dark:border-violet-700 dark:text-violet-300" },
  { key: "endpoint", label: "端点", cls: "border-slate-300 text-slate-600 dark:border-slate-600 dark:text-slate-300" },
];

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const push = useToastStore((s) => s.push);
  return (
    <button
      type="button"
      aria-label={`复制${label}`}
      className="rounded-md border border-slate-300 p-1 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          push(`已复制${label}`, "success");
          window.setTimeout(() => setDone(false), 1200);
        } else {
          push("复制失败", "error");
        }
      }}
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

export default function IntelDetailDrawer({ item, source, agentEnabled, onTraffic, onClose }: IntelDetailDrawerProps) {
  const mutating = useIntelligenceStore((s) => s.mutating);
  const retrying = useIntelligenceStore((s) => s.retrying);
  const mutateError = useIntelligenceStore((s) => s.mutateError);
  const updateStatus = useIntelligenceStore((s) => s.updateStatus);
  const retryCredentials = useIntelligenceStore((s) => s.retryCredentials);
  const push = useToastStore((s) => s.push);

  if (!item) return null;
  const creds = item.kind === "credential" ? item.credentials : undefined;
  const accounts = creds?.accounts ?? [];
  const trafficRefs = creds?.traffic ?? [];
  const canEditStatus = source.type === "task" && !item.inherited;
  const canRetry = canEditStatus && agentEnabled && creds?.state !== "processing" && creds?.state !== "queued";
  const statusOptions = Object.entries(INTEL_STATUS_LABELS[item.kind] ?? {}).map(([value, label]) => ({ value, label }));
  const contentIsJson = /^[{[]/.test(item.content.trimStart());

  const sessionsTo = source.type === "task" ? `?tab=sessions${item.sourceSession ? `&session=${encodeURIComponent(item.sourceSession)}` : ""}` : "";

  return (
    <Drawer open onClose={onClose} title={item.title} width="30rem">
      <div className="flex flex-col gap-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-xs ${kindBadgeClass(item.kind)}`}>{kindLabel(item.kind)}</span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {confidenceLabel(item.confidence)}
          </span>
          {item.inherited && (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              继承自任务 #{item.taskId}
            </span>
          )}
          <span className="text-xs text-slate-400 dark:text-slate-500">
            任务 #{item.taskId} · {item.worker || "Agent"}
            {item.nodeId ? ` · 节点 #${item.nodeId}` : ""}
          </span>
        </div>

        {mutateError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
            {mutateError}
          </p>
        )}

        {/* 状态:task 域可改(资产域 server 无 PATCH 端点,展示只读) */}
        {canEditStatus && statusOptions.length > 0 ? (
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-slate-500 dark:text-slate-400">状态</span>
            <Select
              value={item.status}
              options={statusOptions}
              onChange={(v) => {
                void updateStatus(item.id, v).then((ok) => {
                  if (ok) push("状态已更新", "success");
                  else push("状态更新失败", "error");
                });
              }}
            />
            {mutating && <span className="text-xs text-slate-400 dark:text-slate-500">保存中…</span>}
          </div>
        ) : (
          <p className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            状态
            <span className={`rounded-full px-2 py-0.5 text-xs ${statusBadgeClass(item.kind, item.status)}`}>
              {statusLabel(item.kind, item.status)}
            </span>
            <span className="text-xs">只读</span>
          </p>
        )}

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-medium text-slate-700 dark:text-slate-200">内容</span>
            <CopyButton text={item.content} label="内容" />
          </div>
          <CodeBlock code={item.content} language={contentIsJson ? "json" : "text"} maxHeight="16rem" />
        </div>

        {/* 凭据解析载荷 */}
        {creds && (
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className={`rounded-full px-2 py-0.5 ${statusBadgeClass("credential", creds.state === "ready" ? "verified" : "")}`}>
                {credentialStateLabel(creds.state)}
              </span>
              <span>{creds.method === "rules" ? "规则整理" : "Agent 整理"}</span>
              {creds.model && (
                <span>
                  {creds.model} · {creds.inputTokens + creds.outputTokens > 0 ? `${creds.inputTokens}+${creds.outputTokens} tok` : "0 tok"}
                </span>
              )}
            </div>
            {creds.error && <p className="text-xs text-red-500 dark:text-red-400">{creds.error}</p>}
            {creds.note && <p className="text-xs text-slate-500 dark:text-slate-400">{creds.note}</p>}
            {accounts.map((a, i) => (
              <div key={i} className="flex flex-col gap-1.5 rounded-lg border border-slate-200 p-2 dark:border-slate-700">
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>账号 {i + 1}</span>
                  {a.label && <span>· {a.label}</span>}
                  {a.protocol && <span className="rounded border border-slate-300 px-1 dark:border-slate-600">{a.protocol}</span>}
                </div>
                {ACCOUNT_FIELDS.map(({ key, label, cls }) =>
                  a[key] ? (
                    <div key={key} className="flex items-start gap-2">
                      <span className="w-14 shrink-0 pt-1 text-xs text-slate-400 dark:text-slate-500">{label}</span>
                      <code className={`min-w-0 flex-1 break-all rounded border px-1.5 py-1 font-mono text-xs ${cls}`}>{a[key]}</code>
                      <CopyButton text={a[key] ?? ""} label={label} />
                    </div>
                  ) : null,
                )}
              </div>
            ))}
            {trafficRefs.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="text-xs text-slate-500 dark:text-slate-400">关联流量({trafficRefs.length})</span>
                {trafficRefs.map((t) => (
                  <div key={t.id} className="flex flex-col gap-1 rounded-lg border border-slate-200 p-2 dark:border-slate-700">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono">
                        {t.method} {t.status > 0 ? `· ${t.status}` : ""}
                      </span>
                      <span className="break-all font-mono">{t.url}</span>
                    </div>
                    <div className="max-h-24 overflow-auto">
                      <CodeBlock code={t.excerpt || "(空)"} language="http" maxHeight="6rem" />
                    </div>
                    <button
                      type="button"
                      className="inline-flex w-fit items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      onClick={() => onTraffic(t.id)}
                    >
                      查看报文
                    </button>
                  </div>
                ))}
              </div>
            )}
            {creds.trafficNote && <p className="text-xs text-slate-500 dark:text-slate-400">{creds.trafficNote}</p>}
            {canRetry && (
              <button
                type="button"
                disabled={retrying}
                className="inline-flex w-fit items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                onClick={() => {
                  void retryCredentials(item.id).then((ok) => {
                    if (ok) push("已重新排队凭据整理", "success");
                    else push("凭据重试失败", "error");
                  });
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
                重新解析凭据
              </button>
            )}
          </div>
        )}

        <div>
          <p className="mb-1 font-medium text-slate-700 dark:text-slate-200">证据</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-100 p-3 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {item.evidence}
          </pre>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span>
            关联资产:
            {item.assetIds.length > 0 ? item.assetIds.map((id) => `#${id}`).join(" ") : "无"}
          </span>
          <span>创建:{item.createdAt.replace("T", " ").slice(0, 19)}</span>
        </div>

        {source.type === "task" && (
          <Link to={sessionsTo} className="inline-flex w-fit items-center gap-1 text-sm text-emerald-600 underline underline-offset-2 hover:text-emerald-500 dark:text-emerald-400 dark:hover:text-emerald-300">
            <ExternalLink className="h-3.5 w-3.5" />
            {item.sourceSession ? "在会话中查看来源" : "前往会话"}
          </Link>
        )}
      </div>
    </Drawer>
  );
}
