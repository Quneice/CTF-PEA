// lib/download.ts — blob 下载 / Content-Disposition 文件名解析(Phase 2 基建)。
// 语义移植 up:web/src/lib/api.ts(6997a46)的 downloadFilename 与 workspaceDownload /
// exportFindings 里的 fetch→blob→<a download> 流程。错误与 lib/api.ts 的 ApiError 同构:
// 非 2xx 按后端 {error, code, params} 信封抛 ApiError,网络失败抛 status=0 network_error。
// 注:api() 会把响应体当 JSON 文本读,不适合二进制,故这里直接用 fetch + token
// (与 api() 同一 baseUrl/Authorization 约定)。

import { ApiError, apiBase, getApiToken } from "./api";

/** RFC 5987 的 filename* 优先(保留 UTF-8 文件名),老式 filename 兜底;解析不到返回空串。 */
export function filenameFromDisposition(header: string): string {
  const encoded = header.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.replace(/^"|"$/g, ""));
    } catch {
      // 编码非法 → 落回传统 filename
    }
  }
  const legacy = header.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i);
  return (legacy?.[1] ?? legacy?.[2] ?? "").trim();
}

/** 把 blob 落为浏览器下载(临时 <a download> + objectURL 回收)。仅浏览器环境可用。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * 下载类 API 统一入口:GET(或自定义 init)→ blob → downloadBlob。
 * 文件名优先取后端 Content-Disposition,取不到用路径末段(去掉查询串),再不行 "download"。
 */
export async function apiDownload(path: string, init: RequestInit = {}): Promise<void> {
  const headers: Record<string, string> = {
    ...((init.headers as Record<string, string>) ?? {}),
  };
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(apiBase() + path, { ...init, headers });
  } catch (e) {
    throw new ApiError(0, "network_error", e instanceof Error ? e.message : "网络请求失败");
  }

  if (!res.ok) {
    let body: unknown = null;
    const text = await res.text().catch(() => "");
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    const env = (body ?? {}) as { error?: unknown; code?: unknown; params?: unknown };
    const code = typeof env.code === "string" ? env.code : `http_${res.status}`;
    const message = typeof env.error === "string" ? env.error : res.statusText || "下载失败";
    const params = env.params && typeof env.params === "object" ? (env.params as Record<string, unknown>) : null;
    throw new ApiError(res.status, code, message, params);
  }

  const blob = await res.blob();
  const name = filenameFromDisposition(res.headers.get("Content-Disposition") ?? "");
  const fallback = path.split("?")[0].split("/").pop() || "download";
  downloadBlob(blob, name || fallback);
}
