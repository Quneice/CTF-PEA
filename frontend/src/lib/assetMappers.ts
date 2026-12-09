// lib/assetMappers.ts — server 资产 JSON ↔ 桌面类型的共享映射层。
// server 契约(db/assets.go,已 grep 核实):Asset JSON 为 snake_case 且类型字段名是 type,
// 桌面版统一映射为 Asset.kind(计划钦定)。Task 10(useTaskAssetsStore)与 Task 17
// (useAssetsStore)逐字重复过这份映射,审查后抽取共享;favicon_mmh3/extra 两字段
// 此前两处都遗漏,抽取时补上(db/assets.go:46,56 → types.ts Asset.faviconMmh3/extra)。
// 纯函数层,不含请求管道(loadList/分页等仍留在各 store)。
import type { Asset, AssetKind } from "./types";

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
  };
}
