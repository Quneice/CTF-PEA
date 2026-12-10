// Types and REST calls for the editable Web fingerprint library.
// Backend shapes: internal/pentesttools/fingerprints/fingerprints.go.

import { api } from './api';

export interface FingerprintStaticString {
  pattern: string;
  location: string;
  confidence?: number;
  is_regex?: boolean;
  description?: string;
}

export interface FingerprintFileHash {
  path: string;
  hash: string;
  algorithm?: string;
  confidence?: number;
  description?: string;
}

export interface FingerprintPath {
  path: string;
  method?: string;
  status_code?: number | number[];
  confidence?: number;
  response_pattern?: string;
  description?: string;
}

export interface FingerprintVulnerability {
  id: string;
  name: string;
  severity?: string;
  affected_versions?: string;
  exploit_path?: string;
  references?: string[];
}

export interface FingerprintCollection {
  static_strings?: FingerprintStaticString[];
  file_hashes?: FingerprintFileHash[];
  paths?: FingerprintPath[];
}

export interface FingerprintDocument {
  schema_version?: number;
  id: string;
  enabled: boolean;
  name: string;
  category: string;
  fingerprints: FingerprintCollection;
  vulnerabilities?: FingerprintVulnerability[];
  builtin?: boolean;
  overridden?: boolean;
  updated_at?: string;
}

export interface FingerprintSummary {
  id: string;
  name: string;
  category: string;
  builtin: boolean;
  overridden: boolean;
  enabled: boolean;
  static_count: number;
  hash_count: number;
  path_count: number;
  vuln_count: number;
  updated_at?: string;
}

export interface FingerprintListResult {
  items: FingerprintSummary[];
  total: number;
  page: number;
  page_size: number;
  counts: Record<string, number>;
}

export type FingerprintFilter = 'all' | 'builtin' | 'overridden' | 'custom' | 'disabled';

export interface FingerprintListParams {
  query?: string;
  page?: number;
  pageSize?: number;
  filter?: FingerprintFilter;
}

const BASE = '/api/pentest-tools/fingerprints';

export async function listFingerprints(params: FingerprintListParams = {}): Promise<FingerprintListResult> {
  const search = new URLSearchParams();
  if (params.query?.trim()) search.set('q', params.query.trim());
  if (params.page) search.set('page', String(params.page));
  if (params.pageSize) search.set('page_size', String(params.pageSize));
  if (params.filter && params.filter !== 'all') search.set('filter', params.filter);
  const suffix = search.toString();
  return api<FingerprintListResult>(suffix ? `${BASE}?${suffix}` : BASE);
}

export function getFingerprint(id: string): Promise<FingerprintDocument> {
  return api<FingerprintDocument>(`${BASE}/${encodeURIComponent(id)}`);
}

export function saveFingerprint(doc: FingerprintDocument): Promise<FingerprintDocument> {
  return api<FingerprintDocument>(`${BASE}/${encodeURIComponent(doc.id)}`, {
    method: 'PUT',
    body: JSON.stringify(doc),
  });
}

export function deleteFingerprint(id: string): Promise<{ id: string; deleted: boolean; reset: boolean }> {
  return api<{ id: string; deleted: boolean; reset: boolean }>(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
