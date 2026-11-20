// stores/useLlmSettingsStore.ts — LLM profile 管理。
// GET  /api/llm/profiles → {profiles: LLMProfileDTO[]}(id 为字符串,api_key 永不下发,
//                            以 api_key_hint 呈现尾缀)
// POST /api/llm/profiles → 新建/更新(api_key 留空 = 保留已存 key)
// POST /api/llm/profiles/active {id} / DELETE /api/llm/profiles/{id}
// POST /api/llm/test → 连通性测试
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface LlmProfile {
  id: string;
  name: string;
  format: string;
  baseUrl: string;
  model: string;
  apiKeyHint: string;
  streaming: boolean;
  isDefault: boolean;
}

interface RawProfile {
  id?: string;
  name?: string;
  format?: string;
  base_url?: string;
  model?: string;
  api_key_hint?: string;
  streaming?: boolean;
  is_default?: boolean;
}

export interface SaveProfileInput {
  id?: string;
  name: string;
  format: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  /** 该 profile 是否已存有 key(编辑时可留空 apiKey) */
  hasStoredKey?: boolean;
  streaming?: boolean;
  ratePerSecond?: number;
}

interface LlmSettingsState {
  profiles: LlmProfile[];
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  save: (input: SaveProfileInput) => Promise<boolean>;
  activate: (id: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  test: (input: SaveProfileInput) => Promise<boolean>;
  clearError: () => void;
}

function mapProfile(p: RawProfile): LlmProfile {
  return {
    id: p.id ?? "",
    name: p.name ?? "",
    format: p.format ?? "openai",
    baseUrl: p.base_url ?? "",
    model: p.model ?? "",
    apiKeyHint: p.api_key_hint ?? "",
    streaming: p.streaming ?? true,
    isDefault: p.is_default ?? false,
  };
}

function bodyOf(input: SaveProfileInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: input.name,
    format: input.format,
    model: input.model,
    base_url: input.baseUrl ?? "",
    api_key: input.apiKey ?? "",
  };
  if (input.streaming != null) body.streaming = input.streaming;
  if (input.ratePerSecond != null) body.rate_per_second = input.ratePerSecond;
  if (input.id != null) body.id = Number(input.id);
  return body;
}

export const useLlmSettingsStore = create<LlmSettingsState>()((set, get) => ({
  profiles: [],
  loading: false,
  error: null,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const r = await api<{ profiles: RawProfile[] }>("/api/llm/profiles");
      set({ profiles: (r.profiles ?? []).map(mapProfile), loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  save: async (input) => {
    // 客户端校验:名称/模型必填;新建(未存 key)时 api_key 必填
    if (!input.name.trim()) {
      set({ error: "配置名称不能为空" });
      return false;
    }
    if (!input.model.trim()) {
      set({ error: "模型名不能为空" });
      return false;
    }
    if (!input.apiKey && !input.hasStoredKey) {
      set({ error: "API Key 不能为空" });
      return false;
    }
    set({ error: null });
    try {
      await api("/api/llm/profiles", { method: "POST", body: JSON.stringify(bodyOf(input)) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "保存失败" });
      return false;
    }
  },

  activate: async (id) => {
    try {
      await api("/api/llm/profiles/active", { method: "POST", body: JSON.stringify({ id: Number(id) }) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "激活失败" });
      return false;
    }
  },

  remove: async (id) => {
    try {
      await api(`/api/llm/profiles/${id}`, { method: "DELETE" });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "删除失败" });
      return false;
    }
  },

  test: async (input) => {
    set({ error: null });
    try {
      await api("/api/llm/test", { method: "POST", body: JSON.stringify(bodyOf(input)) });
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "测试失败" });
      return false;
    }
  },

  clearError: () => set({ error: null }),
}));
