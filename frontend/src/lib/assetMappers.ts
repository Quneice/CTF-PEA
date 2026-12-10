// lib/assetMappers.ts — server 资产 JSON ↔ 桌面类型的共享映射层。
// server 契约(db/assets.go,已 grep 核实):Asset JSON 为 snake_case 且类型字段名是 type,
// 桌面版统一映射为 Asset.kind(计划钦定)。Task 10(useTaskAssetsStore)与 Task 17
// (useAssetsStore)逐字重复过这份映射,审查后抽取共享;favicon_mmh3/extra 两字段
// 此前两处都遗漏,抽取时补上(db/assets.go:46,56 → types.ts Asset.faviconMmh3/extra)。
// 纯函数层,不含请求管道(loadList/分页等仍留在各 store)。
import type {
  AccessPath,
  Asset,
  Asset360,
  AssetCategory,
  AssetCredential,
  AssetDNSRecord,
  AssetFoothold,
  AssetIntelItem,
  AssetKind,
  AssetPrivilege,
  AssetRelation,
  AssetStatus,
  AssetStatusEvent,
  AssetTLSCertificate,
  AttackStep,
} from "./types";

/** 资产类型页签(顺序与上游一致:根域名 / IP / 子域名 / 应用 / 服务 / 接口)。 */
export const ASSET_KINDS: AssetKind[] = ["root_domain", "ip", "subdomain", "app", "service", "endpoint"];

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  root_domain: "根域名",
  ip: "IP",
  subdomain: "子域名",
  app: "应用",
  service: "服务",
  endpoint: "接口",
};

/** server Asset 原始 JSON(snake_case,type)形状。 */
export interface RawAsset {
  id?: number | string;
  type?: string;
  company_id?: number | null;
  task_ids?: number[];
  domain?: string;
  root_domain?: string;
  ip?: string;
  c_segment?: string;
  port?: number | null;
  icp?: string;
  bound_domains?: string[];
  open_ports?: Array<Record<string, unknown>>;
  record_type?: string;
  record_value?: string[] | string;
  bundle_id?: string;
  app_name?: string;
  category?: string;
  app_description?: string;
  app_icp?: string;
  url?: string;
  service_type?: string;
  service_name?: string;
  favicon_mmh3?: string;
  status_code?: number | null;
  content_length?: number | null;
  page_title?: string;
  technologies?: string[];
  auth?: Array<Record<string, unknown>>;
  method?: string;
  params?: Array<Record<string, unknown>>;
  extra?: Record<string, unknown>;
  last_seen?: string;
  task_source?: string;
  task_source_summary?: string;
  task_source_node_id?: number | null;
  os?: string;
  country?: string;
  city?: string;
  asn?: string;
  org?: string;
  banner?: string;
  note?: string;
  tags?: string[];
  importance?: string;
  asset_status?: string;
  source_type?: string;
  source_detail?: Record<string, unknown>;
  batch_id?: string;
  created_by_batch?: string;
  segment_id?: number | null;
  segment_label?: string;
  segment_layer?: string;
  via_pivot_id?: number | null;
  pivot_kind?: string;
  pivot_status?: string;
  detail_kind?: string;
  online_status?: string;
  activity_level?: string;
  activity_score?: number | string;
  primary_category_id?: number | string | null;
  network_position?: string;
  privilege_count?: number | string;
  foothold_count?: number | string;
  access_path_count?: number | string;
}

/** server Asset(snake_case,type)→ 桌面 Asset(camelCase,kind)。 */
export function mapAsset(raw: RawAsset): Asset {
  return {
    id: Number(raw.id ?? 0),
    kind: (raw.type ?? "root_domain") as AssetKind,
    companyId: raw.company_id != null ? Number(raw.company_id) : undefined,
    taskIds: raw.task_ids ?? [],
    domain: raw.domain || undefined,
    rootDomain: raw.root_domain || undefined,
    ip: raw.ip || undefined,
    cSegment: raw.c_segment || undefined,
    port: raw.port != null ? Number(raw.port) : undefined,
    icp: raw.icp || undefined,
    boundDomains: raw.bound_domains,
    openPorts: raw.open_ports?.map((p) => ({ port: Number(p.port ?? 0), service: p.service ? String(p.service) : undefined })),
    recordType: raw.record_type || undefined,
    recordValue: raw.record_value,
    bundleId: raw.bundle_id || undefined,
    appName: raw.app_name || undefined,
    category: raw.category || undefined,
    appDescription: raw.app_description || undefined,
    appIcp: raw.app_icp || undefined,
    url: raw.url || undefined,
    serviceType: raw.service_type || undefined,
    serviceName: raw.service_name || undefined,
    faviconMmh3: raw.favicon_mmh3 || undefined,
    statusCode: raw.status_code != null ? Number(raw.status_code) : undefined,
    contentLength: raw.content_length != null ? Number(raw.content_length) : undefined,
    pageTitle: raw.page_title || undefined,
    technologies: raw.technologies,
    auth: raw.auth,
    method: raw.method || undefined,
    params: raw.params,
    extra: raw.extra,
    lastSeen: raw.last_seen ?? "",
    taskSource: raw.task_source || undefined,
    taskSourceSummary: raw.task_source_summary || undefined,
    taskSourceNodeId: raw.task_source_node_id != null ? Number(raw.task_source_node_id) : undefined,
    os: raw.os || undefined,
    country: raw.country || undefined,
    city: raw.city || undefined,
    asn: raw.asn || undefined,
    org: raw.org || undefined,
    banner: raw.banner || undefined,
    note: raw.note || undefined,
    tags: raw.tags,
    importance: (raw.importance ?? "") as Asset["importance"],
    assetStatus: (raw.asset_status ?? "") as Asset["assetStatus"],
    sourceType: raw.source_type || undefined,
    sourceDetail: raw.source_detail,
    batchId: raw.batch_id || undefined,
    createdByBatch: raw.created_by_batch || undefined,
    segmentId: raw.segment_id != null && Number(raw.segment_id) > 0 ? Number(raw.segment_id) : undefined,
    segmentLabel: raw.segment_label || undefined,
    segmentLayer: raw.segment_layer || undefined,
    viaPivotId: raw.via_pivot_id != null && Number(raw.via_pivot_id) > 0 ? Number(raw.via_pivot_id) : undefined,
    pivotKind: raw.pivot_kind || undefined,
    pivotStatus: raw.pivot_status || undefined,
    detailKind: (raw.detail_kind || undefined) as Asset["detailKind"],
    onlineStatus: (raw.online_status || undefined) as Asset["onlineStatus"],
    activityLevel: (raw.activity_level || undefined) as Asset["activityLevel"],
    activityScore: raw.activity_score != null ? Number(raw.activity_score) : undefined,
    primaryCategoryId:
      raw.primary_category_id != null && Number(raw.primary_category_id) > 0
        ? Number(raw.primary_category_id)
        : undefined,
    networkPosition: raw.network_position || undefined,
    privilegeCount: raw.privilege_count != null ? Number(raw.privilege_count) : undefined,
    footholdCount: raw.foothold_count != null ? Number(raw.foothold_count) : undefined,
    accessPathCount: raw.access_path_count != null ? Number(raw.access_path_count) : undefined,
  };
}

// ── 资产模型 v2：360 聚合与 ops 实体映射 ───────────────────────────────────

function num(v: unknown): number {
  return v == null || v === "" ? 0 : Number(v);
}

function optionalNum(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : undefined;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export interface RawAssetStatus {
  asset_id?: unknown;
  online_status?: unknown;
  activity_level?: unknown;
  activity_score?: unknown;
  activity_window_days?: unknown;
  check_method?: unknown;
  response_time_ms?: unknown;
  consecutive_failures?: unknown;
  last_online_at?: unknown;
  last_offline_at?: unknown;
  last_checked_at?: unknown;
  detail?: unknown;
}

export function mapAssetStatus(raw: RawAssetStatus): AssetStatus {
  return {
    assetId: num(raw.asset_id),
    onlineStatus: (str(raw.online_status) || "unknown") as AssetStatus["onlineStatus"],
    activityLevel: (str(raw.activity_level) || "unknown") as AssetStatus["activityLevel"],
    activityScore: num(raw.activity_score),
    activityWindowDays: num(raw.activity_window_days),
    checkMethod: str(raw.check_method) || undefined,
    responseTimeMs: num(raw.response_time_ms),
    consecutiveFailures: num(raw.consecutive_failures),
    lastOnlineAt: str(raw.last_online_at) || undefined,
    lastOfflineAt: str(raw.last_offline_at) || undefined,
    lastCheckedAt: str(raw.last_checked_at) || undefined,
    detail: (raw.detail as Record<string, unknown> | undefined) ?? undefined,
  };
}

export interface RawAssetStatusEvent {
  id?: unknown;
  asset_id?: unknown;
  event_type?: unknown;
  old_value?: unknown;
  new_value?: unknown;
  source?: unknown;
  checked_at?: unknown;
  detail?: unknown;
}

export function mapAssetStatusEvent(raw: RawAssetStatusEvent): AssetStatusEvent {
  return {
    id: num(raw.id),
    assetId: num(raw.asset_id),
    eventType: str(raw.event_type),
    oldValue: (raw.old_value as Record<string, unknown> | undefined) ?? undefined,
    newValue: (raw.new_value as Record<string, unknown> | undefined) ?? undefined,
    source: str(raw.source) || undefined,
    checkedAt: str(raw.checked_at) || undefined,
    detail: (raw.detail as Record<string, unknown> | undefined) ?? undefined,
  };
}

export interface RawAssetCredential {
  id?: unknown;
  company_id?: unknown;
  first_task_id?: unknown;
  credential_type?: unknown;
  account?: unknown;
  domain?: unknown;
  secret_value?: unknown;
  secret_extra?: unknown;
  storage_mode?: unknown;
  target_asset_id?: unknown;
  source?: unknown;
  source_asset_id?: unknown;
  status?: unknown;
  first_seen_at?: unknown;
  last_seen_at?: unknown;
  last_verified_at?: unknown;
  notes?: unknown;
}

export function mapAssetCredential(raw: RawAssetCredential): AssetCredential {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    firstTaskId: optionalNum(raw.first_task_id),
    credentialType: str(raw.credential_type),
    account: str(raw.account),
    domain: str(raw.domain),
    secretValue: str(raw.secret_value),
    secretExtra: (raw.secret_extra as Record<string, unknown> | undefined) ?? undefined,
    storageMode: str(raw.storage_mode) || "plaintext",
    targetAssetId: optionalNum(raw.target_asset_id),
    source: str(raw.source) || undefined,
    sourceAssetId: optionalNum(raw.source_asset_id),
    status: str(raw.status),
    firstSeenAt: str(raw.first_seen_at) || undefined,
    lastSeenAt: str(raw.last_seen_at) || undefined,
    lastVerifiedAt: str(raw.last_verified_at) || undefined,
    notes: str(raw.notes) || undefined,
  };
}

export interface RawAssetCategory {
  id?: unknown;
  company_id?: unknown;
  parent_id?: unknown;
  code?: unknown;
  name?: unknown;
  category_type?: unknown;
  description?: unknown;
  sort_order?: unknown;
  enabled?: unknown;
}

export function mapAssetCategory(raw: RawAssetCategory): AssetCategory {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    parentId: optionalNum(raw.parent_id),
    code: str(raw.code),
    name: str(raw.name),
    categoryType: str(raw.category_type) || "business_system",
    description: str(raw.description) || undefined,
    sortOrder: num(raw.sort_order),
    enabled: num(raw.enabled) !== 0,
  };
}

export interface RawAssetDNSRecord {
  id?: unknown;
  asset_id?: unknown;
  record_type?: unknown;
  value?: unknown;
  priority?: unknown;
  ttl?: unknown;
  resolved_ip_asset_id?: unknown;
  source?: unknown;
  is_current?: unknown;
  first_seen?: unknown;
  last_seen?: unknown;
}

export function mapAssetDNSRecord(raw: RawAssetDNSRecord): AssetDNSRecord {
  return {
    id: num(raw.id),
    assetId: num(raw.asset_id),
    recordType: str(raw.record_type),
    value: str(raw.value),
    priority: num(raw.priority),
    ttl: num(raw.ttl),
    resolvedIpAssetId: optionalNum(raw.resolved_ip_asset_id),
    source: str(raw.source) || undefined,
    isCurrent: num(raw.is_current) !== 0,
    firstSeen: str(raw.first_seen) || undefined,
    lastSeen: str(raw.last_seen) || undefined,
  };
}

export interface RawAssetTLS {
  id?: unknown;
  company_id?: unknown;
  sha256?: unknown;
  subject?: unknown;
  issuer?: unknown;
  serial?: unknown;
  san?: unknown;
  not_before?: unknown;
  not_after?: unknown;
  first_seen?: unknown;
  last_seen?: unknown;
}

export function mapAssetTLS(raw: RawAssetTLS): AssetTLSCertificate {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    sha256: str(raw.sha256),
    subject: str(raw.subject),
    issuer: str(raw.issuer),
    serial: str(raw.serial) || undefined,
    san: Array.isArray(raw.san) ? raw.san.map(String) : undefined,
    notBefore: str(raw.not_before) || undefined,
    notAfter: str(raw.not_after) || undefined,
    firstSeen: str(raw.first_seen) || undefined,
    lastSeen: str(raw.last_seen) || undefined,
  };
}

export interface RawAccessPath {
  id?: unknown;
  company_id?: unknown;
  task_id?: unknown;
  parent_path_id?: unknown;
  name?: unknown;
  path_type?: unknown;
  direction?: unknown;
  entry_asset_id?: unknown;
  entry_zone_id?: unknown;
  target_asset_id?: unknown;
  target_zone_id?: unknown;
  source_network_position?: unknown;
  target_network_position?: unknown;
  status?: unknown;
  availability?: unknown;
  last_verified_at?: unknown;
  last_success_at?: unknown;
  last_failure_at?: unknown;
  failure_reason?: unknown;
  success_count?: unknown;
  failure_count?: unknown;
  credential_id?: unknown;
  vulnerability_id?: unknown;
  pivot_id?: unknown;
  first_used_at?: unknown;
  last_used_at?: unknown;
  evidence?: unknown;
  notes?: unknown;
}

export function mapAccessPath(raw: RawAccessPath): AccessPath {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    taskId: num(raw.task_id),
    parentPathId: optionalNum(raw.parent_path_id),
    name: str(raw.name),
    pathType: str(raw.path_type),
    direction: str(raw.direction),
    entryAssetId: optionalNum(raw.entry_asset_id),
    entryZoneId: num(raw.entry_zone_id),
    targetAssetId: optionalNum(raw.target_asset_id),
    targetZoneId: num(raw.target_zone_id),
    sourceNetworkPosition: str(raw.source_network_position) || "unknown",
    targetNetworkPosition: str(raw.target_network_position) || "unknown",
    status: str(raw.status),
    availability: str(raw.availability),
    lastVerifiedAt: str(raw.last_verified_at) || undefined,
    lastSuccessAt: str(raw.last_success_at) || undefined,
    lastFailureAt: str(raw.last_failure_at) || undefined,
    failureReason: str(raw.failure_reason) || undefined,
    successCount: num(raw.success_count),
    failureCount: num(raw.failure_count),
    credentialId: optionalNum(raw.credential_id),
    vulnerabilityId: optionalNum(raw.vulnerability_id),
    pivotId: optionalNum(raw.pivot_id),
    firstUsedAt: str(raw.first_used_at) || undefined,
    lastUsedAt: str(raw.last_used_at) || undefined,
    evidence: (raw.evidence as Record<string, unknown> | undefined) ?? undefined,
    notes: str(raw.notes) || undefined,
  };
}

export interface RawAssetPrivilege {
  id?: unknown;
  company_id?: unknown;
  task_id?: unknown;
  credential_id?: unknown;
  asset_id?: unknown;
  target_scope?: unknown;
  domain_name?: unknown;
  account?: unknown;
  privilege_level?: unknown;
  access_method?: unknown;
  obtained_via_finding_id?: unknown;
  obtained_via_access_path_id?: unknown;
  status?: unknown;
  obtained_at?: unknown;
  last_verified_at?: unknown;
  expires_at?: unknown;
  evidence?: unknown;
  notes?: unknown;
}

export function mapAssetPrivilege(raw: RawAssetPrivilege): AssetPrivilege {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    taskId: num(raw.task_id),
    credentialId: optionalNum(raw.credential_id),
    assetId: optionalNum(raw.asset_id),
    targetScope: str(raw.target_scope) || "host",
    domainName: str(raw.domain_name) || undefined,
    account: str(raw.account),
    privilegeLevel: str(raw.privilege_level),
    accessMethod: str(raw.access_method) || undefined,
    obtainedViaFindingId: optionalNum(raw.obtained_via_finding_id),
    obtainedViaAccessPathId: optionalNum(raw.obtained_via_access_path_id),
    status: str(raw.status),
    obtainedAt: str(raw.obtained_at) || undefined,
    lastVerifiedAt: str(raw.last_verified_at) || undefined,
    expiresAt: str(raw.expires_at) || undefined,
    evidence: (raw.evidence as Record<string, unknown> | undefined) ?? undefined,
    notes: str(raw.notes) || undefined,
  };
}

export interface RawAssetFoothold {
  id?: unknown;
  company_id?: unknown;
  task_id?: unknown;
  privilege_id?: unknown;
  asset_id?: unknown;
  mechanism?: unknown;
  name?: unknown;
  location?: unknown;
  payload_ref?: unknown;
  payload_sha256?: unknown;
  details?: unknown;
  status?: unknown;
  installed_at?: unknown;
  last_checkin_at?: unknown;
  removed_at?: unknown;
  cleanup_steps?: unknown;
  evidence?: unknown;
  notes?: unknown;
}

export function mapAssetFoothold(raw: RawAssetFoothold): AssetFoothold {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    taskId: num(raw.task_id),
    privilegeId: optionalNum(raw.privilege_id),
    assetId: optionalNum(raw.asset_id),
    mechanism: str(raw.mechanism),
    name: str(raw.name) || undefined,
    location: str(raw.location) || undefined,
    payloadRef: str(raw.payload_ref) || undefined,
    payloadSha256: str(raw.payload_sha256) || undefined,
    details: (raw.details as Record<string, unknown> | undefined) ?? undefined,
    status: str(raw.status),
    installedAt: str(raw.installed_at) || undefined,
    lastCheckinAt: str(raw.last_checkin_at) || undefined,
    removedAt: str(raw.removed_at) || undefined,
    cleanupSteps: str(raw.cleanup_steps) || undefined,
    evidence: (raw.evidence as Record<string, unknown> | undefined) ?? undefined,
    notes: str(raw.notes) || undefined,
  };
}

export interface RawAttackStep {
  id?: unknown;
  company_id?: unknown;
  task_id?: unknown;
  step_no?: unknown;
  step_type?: unknown;
  title?: unknown;
  description?: unknown;
  source_asset_id?: unknown;
  target_asset_id?: unknown;
  finding_id?: unknown;
  access_path_id?: unknown;
  credential_id?: unknown;
  privilege_id?: unknown;
  foothold_id?: unknown;
  occurred_at?: unknown;
  evidence?: unknown;
}

export function mapAttackStep(raw: RawAttackStep): AttackStep {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    taskId: num(raw.task_id),
    stepNo: num(raw.step_no),
    stepType: str(raw.step_type),
    title: str(raw.title),
    description: str(raw.description) || undefined,
    sourceAssetId: optionalNum(raw.source_asset_id),
    targetAssetId: optionalNum(raw.target_asset_id),
    findingId: optionalNum(raw.finding_id),
    accessPathId: optionalNum(raw.access_path_id),
    credentialId: optionalNum(raw.credential_id),
    privilegeId: optionalNum(raw.privilege_id),
    footholdId: optionalNum(raw.foothold_id),
    occurredAt: str(raw.occurred_at) || undefined,
    evidence: (raw.evidence as Record<string, unknown> | undefined) ?? undefined,
  };
}

export interface RawAssetIntelItem {
  id?: unknown;
  company_id?: unknown;
  task_id?: unknown;
  intel_type?: unknown;
  title?: unknown;
  value?: unknown;
  normalized_value?: unknown;
  attributes?: unknown;
  source?: unknown;
  source_url?: unknown;
  confidence?: unknown;
  sensitivity?: unknown;
  related_asset_id?: unknown;
  status?: unknown;
  collected_at?: unknown;
  sources?: unknown;
}

export function mapAssetIntelItem(raw: RawAssetIntelItem): AssetIntelItem {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    taskId: optionalNum(raw.task_id),
    intelType: str(raw.intel_type),
    title: str(raw.title),
    value: str(raw.value),
    normalizedValue: str(raw.normalized_value) || undefined,
    attributes: (raw.attributes as Record<string, unknown> | undefined) ?? undefined,
    source: str(raw.source) || undefined,
    sourceUrl: str(raw.source_url) || undefined,
    confidence: num(raw.confidence),
    sensitivity: str(raw.sensitivity),
    relatedAssetId: optionalNum(raw.related_asset_id),
    status: str(raw.status),
    collectedAt: str(raw.collected_at) || undefined,
    sources: Array.isArray(raw.sources) ? raw.sources.map(String) : undefined,
  };
}

export interface RawAssetRelation {
  id?: unknown;
  company_id?: unknown;
  src_asset_id?: unknown;
  dst_asset_id?: unknown;
  relation_type?: unknown;
  confidence?: unknown;
  source?: unknown;
  metadata?: unknown;
  is_current?: unknown;
}

export function mapAssetRelation(raw: RawAssetRelation): AssetRelation {
  return {
    id: num(raw.id),
    companyId: optionalNum(raw.company_id),
    srcAssetId: num(raw.src_asset_id),
    dstAssetId: num(raw.dst_asset_id),
    relationType: str(raw.relation_type),
    confidence: num(raw.confidence),
    source: str(raw.source) || undefined,
    metadata: (raw.metadata as Record<string, unknown> | undefined) ?? undefined,
    isCurrent: num(raw.is_current) !== 0,
  };
}

export interface RawAsset360 {
  asset?: RawAsset;
  details?: {
    root_domain?: Record<string, unknown>;
    subdomain?: Record<string, unknown>;
    ip?: Record<string, unknown>;
    service?: Record<string, unknown>;
    web_page?: Record<string, unknown>;
    api?: Record<string, unknown>;
    app?: Record<string, unknown>;
  };
  status?: RawAssetStatus | null;
  categories?: RawAssetCategory[];
  dns?: RawAssetDNSRecord[];
  tls?: RawAssetTLS[];
  access_paths?: RawAccessPath[];
  privileges?: RawAssetPrivilege[];
  footholds?: RawAssetFoothold[];
  intel?: RawAssetIntelItem[];
  attack_steps?: RawAttackStep[];
  relations?: RawAssetRelation[];
}

export function mapAsset360(raw: RawAsset360): Asset360 {
  return {
    asset: mapAsset(raw.asset ?? {}),
    details: {
      rootDomain: raw.details?.root_domain,
      subdomain: raw.details?.subdomain,
      ip: raw.details?.ip,
      service: raw.details?.service,
      webPage: raw.details?.web_page,
      api: raw.details?.api,
      app: raw.details?.app,
    },
    status: raw.status ? mapAssetStatus(raw.status) : undefined,
    categories: (raw.categories ?? []).map(mapAssetCategory),
    dns: (raw.dns ?? []).map(mapAssetDNSRecord),
    tls: (raw.tls ?? []).map(mapAssetTLS),
    accessPaths: (raw.access_paths ?? []).map(mapAccessPath),
    privileges: (raw.privileges ?? []).map(mapAssetPrivilege),
    footholds: (raw.footholds ?? []).map(mapAssetFoothold),
    intel: (raw.intel ?? []).map(mapAssetIntelItem),
    attackSteps: (raw.attack_steps ?? []).map(mapAttackStep),
    relations: (raw.relations ?? []).map(mapAssetRelation),
  };
}
