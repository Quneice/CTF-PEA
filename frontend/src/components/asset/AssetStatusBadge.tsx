// AssetStatusBadge — 资产在线状态徽标(online/offline/unknown)。
import type { AssetOnlineStatus } from "@/lib/types";

const COPY: Record<AssetOnlineStatus, { text: string; cls: string }> = {
  online: {
    text: "在线",
    cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300",
  },
  offline: {
    text: "离线",
    cls: "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300",
  },
  unknown: {
    text: "未知",
    cls: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
  },
};

export default function AssetStatusBadge({ status }: { status?: AssetOnlineStatus | string }) {
  const key = (status === "online" || status === "offline" ? status : "unknown") as AssetOnlineStatus;
  const item = COPY[key];
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${item.cls}`}
      title={`在线状态：${item.text}`}
      data-status={key}
    >
      {item.text}
    </span>
  );
}
