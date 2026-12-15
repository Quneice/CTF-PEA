// lib/ndayTypes.ts — Nday 索引与 POC 的 API 类型（server/nday_api.go）。

export interface NdayBuildState {
  running: boolean;
  phase?: string;
  total: number;
  done: number;
  current?: string;
  error?: string;
  started_at?: string;
  finished_at?: string;
}

export interface NdayStatus {
  root: string;
  /** 仅在从未保存过根目录时返回,用于首次打开页面时自动套用检测到的默认库。 */
  default_root?: string;
  docs: number;
  pocs: number;
  build: NdayBuildState;
  error?: string;
  nuclei_path?: string;
  nuclei_found?: boolean;
  nuclei_version?: string;
}

export interface NdayFacetVendor {
  name: string;
  code?: string;
  count: number;
}

export interface NdayFacetCategory {
  name: string;
  code?: string;
  count: number;
  vendors: NdayFacetVendor[];
}

export interface NdayFacets {
  total: number;
  categories: NdayFacetCategory[];
}

export interface NdayDocSummary {
  id: number;
  title: string;
  cve?: string;
  vendor?: string;
  category?: string;
  source: 'writeup' | 'template';
  excerpt: string;
  has_related: boolean;
  mtime: number;
  /** 该文档已生成的 POC 数量；>0 时列表显示“已生成”。 */
  poc_count?: number;
  latest_generation_status?: NdayGeneration['status'];
}

export interface NdaySearchResult {
  total: number;
  items: NdayDocSummary[];
}

export interface NdayDoc {
  id: number;
  source: 'writeup' | 'template';
  category: string;
  category_code: string;
  vendor: string;
  vendor_code: string;
  title: string;
  cve: string;
  tags: string;
  rel_path: string;
  body: string;
  excerpt: string;
  related_files: string[] | null;
  size: number;
  mtime: number;
  /** 详情接口返回的已生成 POC 标记。 */
  poc_count?: number;
  latest_generation?: NdayGeneration | null;
}

export interface NdayPoc {
  id: number;
  doc_id?: number;
  name: string;
  language: string;
  code_path: string;
  code_hash: string;
  status: 'draft' | 'ready' | 'disabled' | 'invalid';
  validation: string;
  source: string;
  cve?: string;
  product?: string;
  category?: string;
  category_code?: string;
  vendor?: string;
  vendor_code?: string;
  nd_code?: string;
  code?: string;
  created_at: string;
  updated_at: string;
  last_run_at?: string;
  run_count: number;
}

export interface NdayExportResult {
  exported: number;
  errors?: string[];
}

export interface NdayValidation {
  ok: boolean;
  errors?: string[];
  warnings?: string[];
}

export interface NdayGeneration {
  id: number;
  doc_id: number;
  status: 'queued' | 'running' | 'eligible' | 'ineligible' | 'invalid' | 'failed';
  missing: string;
  reason: string;
  poc_id?: number;
  nuclei_poc_id?: number;
  error?: string;
  created_at: string;
  finished_at?: string;
}

export interface NdayPocRun {
  id: number;
  poc_id: number;
  task_id?: number;
  target: string;
  status: 'running' | 'ok' | 'vulnerable' | 'not_vulnerable' | 'error' | 'timeout' | 'denied';
  exit_code: number;
  stdout?: string;
  stderr?: string;
  evidence?: string;
  traffic_hint?: string;
  started_at: string;
  finished_at?: string;
}

export interface NdaySearchParams {
  q: string;
  category: string;
  vendor: string;
  source: string;
  cve: string;
  tag: string;
  page: number;
  page_size: number;
}

export function ndayDocID(doc: NdayDoc): number {
  return doc.id ?? 0;
}

/** 详情 Markdown 的相对图片 → 受鉴权的资源 URL；浏览器 <img> 用 ?token= 认证。 */
export function ndayAssetResolver(docId: number, base: string, token: string | null) {
  return (src: string): string => {
    const rel = src.replace(/^\.\//, '');
    const query = new URLSearchParams({ rel });
    if (token) query.set('token', token);
    return `${base}/api/nday/docs/${docId}/asset?${query.toString()}`;
  };
}
