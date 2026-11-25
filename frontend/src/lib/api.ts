// lib/api.ts — 后端 HTTP 访问层。
// baseURL 由壳注入(Boot 后 BackendAddr()),JWT 经 Authorization: Bearer 附带,
// 与 server/auth.go 的 extractToken 契约一致(Bearer / cookie / ?token=)。
// 非法 token(401 token_expired)统一清 token 并广播,useAuthStore 监听后回 login。

export class ApiError extends Error {
  status: number;
  code: string;
  params: Record<string, unknown> | null;

  constructor(status: number, code: string, message: string, params: Record<string, unknown> | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

let baseUrl = "";

export function setApiBase(url: string): void {
  baseUrl = url.replace(/\/+$/, "");
}

export function apiBase(): string {
  return baseUrl;
}

let token: string | null = null;

export function setApiToken(t: string | null): void {
  token = t;
}

export function getApiToken(): string | null {
  return token;
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/** 注册 401 回调;返回解绑函数。 */
export function onUnauthorized(cb: UnauthorizedListener): () => void {
  unauthorizedListeners.add(cb);
  return () => unauthorizedListeners.delete(cb);
}

function notifyUnauthorized(): void {
  token = null;
  for (const cb of unauthorizedListeners) cb();
}

interface ErrorEnvelope {
  error?: unknown;
  code?: unknown;
  params?: unknown;
}

/** 统一请求入口:JSON 进、JSON 出,错误归一化为 ApiError。 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...((init.headers as Record<string, string>) ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body != null && headers["Content-Type"] == null) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(baseUrl + path, { ...init, headers });
  } catch (e) {
    throw new ApiError(0, "network_error", e instanceof Error ? e.message : "网络请求失败");
  }

  let body: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    const env = (body ?? {}) as ErrorEnvelope;
    const code = typeof env.code === "string" ? env.code : `http_${res.status}`;
    const message = typeof env.error === "string" ? env.error : res.statusText || "请求失败";
    const params = env.params && typeof env.params === "object" ? (env.params as Record<string, unknown>) : null;
    if (res.status === 401 && token) notifyUnauthorized();
    throw new ApiError(res.status, code, message, params);
  }
  return body as T;
}

// ---- 认证端点契约(server/auth.go)----

export interface AuthStatus {
  initialized: boolean;
}

export function authStatus(): Promise<AuthStatus> {
  return api<AuthStatus>("/api/auth/status");
}

export function login(username: string, password: string): Promise<{ token: string }> {
  return api<{ token: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function initPassword(password: string): Promise<{ token: string }> {
  return api<{ token: string }>("/api/auth/init", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
}

export function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  return api<void>("/api/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
  });
}

/** Download a binary/text artifact through the authenticated API. */
export async function downloadArtifact(path: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + path, { headers });
  if (!res.ok) {
    let message = res.statusText || '下载失败';
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // keep status text
    }
    throw new ApiError(res.status, `http_${res.status}`, message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
