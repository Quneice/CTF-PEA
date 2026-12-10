// lib/formatters.ts — 显示格式化纯函数(Phase 2 基建)。
// 语义移植上游各页面内联的 fmt* 函数(6997a46):
// - formatDate:Phase 1 惯例 `T`→空格并截 19 位(pages/* 原写法,不做时区换算)
// - formatDuration:up:web/src/app/(main)/chat/page.tsx fmtDuration(90s → 1m30s)
// - formatBytes:up:web/src/components/traffic-history.tsx fmtBytes(B/KB/MB/GB,1024 进制)
// - formatTokens:up:web/src/app/(main)/dashboard/page.tsx fmtTokens(k/M 缩写)
// - timeAgo:up:web/src/app/(main)/dashboard/page.tsx 相对时间(i18n 文案改为中文硬编码)

/** 时间戳显示:`2026-01-02T03:04:05+08:00` → `2026-01-02 03:04:05`;空值给 —。 */
export function formatDate(s?: string | null): string {
  if (!s) return "—";
  return s.replace("T", " ").slice(0, 19);
}

/** 时长(ms)压缩显示:<60s → `45s`;<1h → `1m30s`;更长 → `2h02m`。 */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, "0")}m`;
}

/** 字节数 1024 进制缩写:`512 B` / `2.0 KB` / `5.0 MB` / `3.0 GB`;非正数给 0 B。 */
export function formatBytes(n: number): string {
  if (n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / 1024 ** i;
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}

/** token 数缩写:≥100万 → M,≥1000 → k,其余原样。 */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

/**
 * 相对时间:`30 秒前` / `5 分钟前` / `3 小时前` / `2 天前`;空值给 —。
 * 入参兼容 ISO 字符串与 unix 秒数字(与上游一致:数字按秒 *1000)。
 */
export function timeAgo(s?: string | number | null): string {
  if (!s) return "—";
  const ms = Date.now() - (typeof s === "number" ? s * 1000 : Date.parse(s));
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}
