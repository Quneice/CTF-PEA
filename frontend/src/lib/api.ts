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

// =====================================================================
// 资产增强:搜索引擎导入 / 标注 PATCH(2026-12-03 设计)
// =====================================================================

export interface ImportSearchResult {
  total: number;
  records: import("./types").EngineRecord[];
  truncated: boolean;
}

export interface ImportCommitResult {
  batch_key: string;
  imported: number;
  updated: number;
  failed: number;
  errors: string[];
}

export interface ImportBatchRaw {
  id: number;
  batch_key: string;
  name: string;
  source_type: string;
  engine?: string;
  query?: string;
  file_name?: string;
  total_fetched: number;
  imported: number;
  updated: number;
  failed: number;
  created_at: string;
}

/** 引擎查询预览(不落库);simpleTarget 优先于 query。 */
export function searchEngineAssets(
  engine: string,
  body: { query?: string; simple_target?: string; page?: number; size?: number; proxy?: string },
): Promise<ImportSearchResult> {
  return api<ImportSearchResult>(`/api/asset-imports/engines/${encodeURIComponent(engine)}/search`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** 文件解析预览(不落库):multipart 上传,绕过 api() 的 JSON Content-Type 强设。 */
export async function parseImportFile(
  file: File,
  format?: { engine_format?: string; container?: string },
): Promise<{ records: import("./types").EngineRecord[]; detected_format: import("./types").DetectedFormat; truncated: boolean; warnings: string[] }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const form = new FormData();
  form.append("file", file);
  if (format?.engine_format) form.append("engine_format", format.engine_format);
  if (format?.container) form.append("container", format.container);
  const res = await fetch(baseUrl + "/api/asset-imports/file/parse", { method: "POST", headers, body: form });
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const env = (body ?? {}) as ErrorEnvelope;
    const message = typeof env.error === "string" ? env.error : res.statusText || "解析失败";
    throw new ApiError(res.status, `http_${res.status}`, message);
  }
  return body as { records: import("./types").EngineRecord[]; detected_format: import("./types").DetectedFormat; truncated: boolean; warnings: string[] };
}

/** 预览确认后的批量入库(分块提交时后续块带 batch_key 并入同一批次)。 */
export function importAssets(body: {
  records: import("./types").EngineRecord[];
  source: { type: string; engine?: string; query?: string; file_name?: string };
  task_id?: number;
  company_id?: number;
  batch_key?: string;
}): Promise<ImportCommitResult> {
  return api<ImportCommitResult>("/api/asset-imports/import", { method: "POST", body: JSON.stringify(body) });
}

/** 导入批次列表(倒序)。 */
export function listImportBatches(limit = 100): Promise<ImportBatchRaw[]> {
  return api<ImportBatchRaw[]>(`/api/asset-imports/batches?limit=${limit}`);
}

/** 批次回滚:只删该批新建且未被再触碰的资产。 */
export function rollbackImportBatch(batchKey: string): Promise<{ deleted: number; skipped: number }> {
  return api<{ deleted: number; skipped: number }>(
    `/api/asset-imports/batches/${encodeURIComponent(batchKey)}`,
    { method: "DELETE" },
  );
}

/** 资产人工标注 PATCH(前端 camelCase → server snake_case 契约)。 */
export function patchAssetAnnotation(id: number, ann: import("./types").AssetAnnotationPatch): Promise<{ ok: boolean }> {
  const body: Record<string, unknown> = {};
  if (ann.note !== undefined) body.note = ann.note;
  if (ann.tags !== undefined) body.tags = ann.tags;
  if (ann.importance !== undefined) body.importance = ann.importance;
  if (ann.assetStatus !== undefined) body.asset_status = ann.assetStatus;
  return api<{ ok: boolean }>(`/api/assets/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

// ── 资产模型 v2：360 / 状态 / 分类 / DNS / TLS / 攻防运营 ──────────────────

export interface AssetStatusPatch {
  onlineStatus?: string;
  activityLevel?: string;
  activityScore?: number;
  activityWindowDays?: number;
  checkMethod?: string;
  responseTimeMs?: number;
  consecutiveFailures?: number;
  lastOnlineAt?: string;
  lastOfflineAt?: string;
  lastCheckedAt?: string;
  detail?: Record<string, unknown>;
}

export function getAsset360(id: number): Promise<import("./assetMappers").RawAsset360> {
  return api<import("./assetMappers").RawAsset360>(`/api/assets/${id}/360`);
}

export function getAssetStatus(id: number): Promise<import("./assetMappers").RawAssetStatus> {
  return api<import("./assetMappers").RawAssetStatus>(`/api/assets/${id}/status`);
}

export function putAssetStatus(id: number, patch: AssetStatusPatch): Promise<import("./assetMappers").RawAssetStatus> {
  const body: Record<string, unknown> = {};
  if (patch.onlineStatus !== undefined) body.online_status = patch.onlineStatus;
  if (patch.activityLevel !== undefined) body.activity_level = patch.activityLevel;
  if (patch.activityScore !== undefined) body.activity_score = patch.activityScore;
  if (patch.activityWindowDays !== undefined) body.activity_window_days = patch.activityWindowDays;
  if (patch.checkMethod !== undefined) body.check_method = patch.checkMethod;
  if (patch.responseTimeMs !== undefined) body.response_time_ms = patch.responseTimeMs;
  if (patch.consecutiveFailures !== undefined) body.consecutive_failures = patch.consecutiveFailures;
  if (patch.lastOnlineAt !== undefined) body.last_online_at = patch.lastOnlineAt;
  if (patch.lastOfflineAt !== undefined) body.last_offline_at = patch.lastOfflineAt;
  if (patch.lastCheckedAt !== undefined) body.last_checked_at = patch.lastCheckedAt;
  if (patch.detail !== undefined) body.detail = patch.detail;
  return api<import("./assetMappers").RawAssetStatus>(`/api/assets/${id}/status`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function getAssetStatusEvents(id: number, limit = 100): Promise<unknown[]> {
  return api<unknown[]>(`/api/assets/${id}/status/events?limit=${limit}`);
}

export function listAssetCategories(companyId?: number): Promise<unknown[]> {
  const q = companyId != null ? `?company_id=${companyId}` : "";
  return api<unknown[]>(`/api/asset-categories${q}`);
}

export function createAssetCategory(body: {
  company_id?: number;
  parent_id?: number;
  code: string;
  name: string;
  category_type?: string;
  description?: string;
  sort_order?: number;
}): Promise<{ id: number }> {
  return api<{ id: number }>("/api/asset-categories", { method: "POST", body: JSON.stringify(body) });
}

export function getAssetCategoriesForAsset(id: number): Promise<unknown[]> {
  return api<unknown[]>(`/api/assets/${id}/categories`);
}

export function setAssetCategories(id: number, categoryIds: number[]): Promise<unknown[]> {
  return api<unknown[]>(`/api/assets/${id}/categories`, {
    method: "POST",
    body: JSON.stringify({ category_ids: categoryIds }),
  });
}

export function getAssetDNS(id: number): Promise<unknown[]> {
  return api<unknown[]>(`/api/assets/${id}/dns`);
}

export function getAssetTLS(id: number): Promise<unknown[]> {
  return api<unknown[]>(`/api/assets/${id}/tls`);
}

export interface AssetOpsListParams {
  task_id?: number;
  company_id?: number;
  asset_id?: number;
  status?: string;
  intel_type?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

function assetOpsQuery(params: AssetOpsListParams): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") q.set(key, String(value));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

export function listAccessPaths(params: AssetOpsListParams = {}): Promise<unknown[]> {
  return api<unknown[]>(`/api/access-paths${assetOpsQuery(params)}`);
}

export function updateAccessPathStatus(
  id: number,
  body: { status?: string; availability?: string; reason?: string; source?: string },
): Promise<unknown> {
  return api<unknown>(`/api/access-paths/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export function listAssetCredentials(params: AssetOpsListParams = {}): Promise<unknown[]> {
  return api<unknown[]>(`/api/asset-credentials${assetOpsQuery(params)}`);
}

/** 敏感信息中心列表（server/intel_api.go）。 */
export interface IntelItemsPage {
  items: unknown[];
  total: number;
  counts: Record<string, number>;
}

export function listIntelItems(params: AssetOpsListParams = {}): Promise<IntelItemsPage> {
  return api<IntelItemsPage>(`/api/intel-items${assetOpsQuery(params)}`);
}

export function updateIntelItemStatus(id: number, status: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/api/intel-items/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export interface IntelScanState {
  enabled: boolean;
  cursor: number;
}

export function getIntelScanState(): Promise<IntelScanState> {
  return api<IntelScanState>("/api/intel-scan/state");
}

export function setIntelScanEnabled(enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
  return api<{ ok: boolean; enabled: boolean }>("/api/intel-scan/state", {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
}

export function rescanIntel(): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>("/api/intel-scan/rescan", { method: "POST", body: "{}" });
}

export function recordCredentialUsage(
  credentialId: number,
  body: {
    assetId?: number;
    serviceAssetId?: number;
    useMethod?: string;
    result?: string;
    usedAt?: string;
    notes?: string;
  },
): Promise<{ ok: boolean }> {
  const raw: Record<string, unknown> = {};
  if (body.assetId !== undefined) raw.asset_id = body.assetId;
  if (body.serviceAssetId !== undefined) raw.service_asset_id = body.serviceAssetId;
  if (body.useMethod !== undefined) raw.use_method = body.useMethod;
  if (body.result !== undefined) raw.result = body.result;
  if (body.usedAt !== undefined) raw.used_at = body.usedAt;
  if (body.notes !== undefined) raw.notes = body.notes;
  return api<{ ok: boolean }>(`/api/asset-credentials/${credentialId}/usages`, {
    method: "POST",
    body: JSON.stringify(raw),
  });
}

export function listAssetPrivileges(params: AssetOpsListParams = {}): Promise<unknown[]> {
  return api<unknown[]>(`/api/asset-privileges${assetOpsQuery(params)}`);
}

export function listAssetFootholds(params: AssetOpsListParams = {}): Promise<unknown[]> {
  return api<unknown[]>(`/api/asset-footholds${assetOpsQuery(params)}`);
}

export function listAttackSteps(params: AssetOpsListParams = {}): Promise<unknown[]> {
  return api<unknown[]>(`/api/attack-steps${assetOpsQuery(params)}`);
}

export interface TaskAssetContextRow {
  task_id: number;
  asset_id: number;
  asset_type: string;
  domain?: string;
  ip?: string;
  url?: string;
  service_name?: string;
  source?: string;
  source_summary?: string;
  network_position: string;
  access_path_id: number;
  engagement_state: string;
}

export function getTaskAssetContext(taskId: number): Promise<TaskAssetContextRow[]> {
  return api<TaskAssetContextRow[]>(`/api/tasks/${taskId}/asset-context`);
}

/** 任务元数据（server/task_metadata.go）：名称/置顶/备注/共享全局资产。 */
export function updateTaskMetadata(
  taskId: string | number,
  patch: { name?: string; pinned?: boolean; remark?: string; share_global_assets?: boolean },
): Promise<unknown> {
  return api(`/api/tasks/${encodeURIComponent(String(taskId))}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

/** 搜索引擎凭据(GET 脱敏形态,由调用方维护未改动字段)。 */
export interface PublicServerSettings {
  configured: boolean;
  host: string;
  ssh_port: number;
  ssh_user: string;
  ssh_password_set: boolean;
  domain: string;
  label: string;
}

export function getPublicServerSettings(): Promise<PublicServerSettings> {
  return api<PublicServerSettings>("/api/settings/public-server");
}

export function savePublicServerSettings(body: {
  host: string;
  ssh_port: number;
  ssh_user: string;
  ssh_password?: string | null;
  domain: string;
  label?: string;
}): Promise<PublicServerSettings> {
  return api<PublicServerSettings>("/api/settings/public-server", { method: "PUT", body: JSON.stringify(body) });
}

export function getSearchEngineSettings(): Promise<Record<string, Record<string, unknown>>> {
  return api<Record<string, Record<string, unknown>>>("/api/settings/search-engines");
}

export function saveSearchEngineSettings(cfg: Record<string, Record<string, unknown>>): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>("/api/settings/search-engines", { method: "PUT", body: JSON.stringify(cfg) });
}

export function testSearchEngine(
  engine: string,
  body: { query?: string; proxy?: string } = {},
): Promise<{ ok: boolean; total?: number; error?: string }> {
  return api<{ ok: boolean; total?: number; error?: string }>(
    `/api/settings/search-engines/${encodeURIComponent(engine)}/test`,
    { method: "POST", body: JSON.stringify(body) },
  );
}
