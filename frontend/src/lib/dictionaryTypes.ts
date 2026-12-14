// Types and REST calls for dir-enum dictionaries.
// Backend shapes: internal/pentesttools/dicts/dicts.go. Keep snake_case.

import { api } from './api';

export interface DictionaryEntry {
  path: string;
  note?: string;
  tags?: string[];
}

export type DictionaryKind = 'path' | 'param';

export interface Dictionary {
  schema_version?: number;
  id: string;
  name: string;
  description: string;
  kind?: DictionaryKind;
  entries: DictionaryEntry[];
}

export interface DictionarySummary {
  id: string;
  name: string;
  description: string;
  kind?: DictionaryKind;
  count: number;
  builtin: boolean;
  updated_at?: string;
}

const BASE = '/api/pentest-tools/dicts';

export async function listDictionaries(kind?: DictionaryKind): Promise<DictionarySummary[]> {
  const query = kind ? `?kind=${kind}` : '';
  const result = await api<{ dicts?: DictionarySummary[] }>(`${BASE}${query}`);
  return result.dicts ?? [];
}

export function getDictionary(id: string): Promise<Dictionary> {
  return api<Dictionary>(`${BASE}/${encodeURIComponent(id)}`);
}

export function saveDictionary(dict: Dictionary): Promise<Dictionary> {
  return api<Dictionary>(`${BASE}/${encodeURIComponent(dict.id)}`, {
    method: 'PUT',
    body: JSON.stringify(dict),
  });
}

export function deleteDictionary(id: string): Promise<{ id: string; deleted: boolean; reset: boolean }> {
  return api<{ id: string; deleted: boolean; reset: boolean }>(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
