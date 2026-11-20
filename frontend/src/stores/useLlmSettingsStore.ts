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

/** /api/llm/test 的请求体:provider(线协议选择)+ profile_id(已存 key 回退)。 */
function testBodyOf(input: SaveProfileInput): Record<string, unknown> {
  const body = bodyOf(input);
  // 服务端 agent.ConfigFrom(req.Provider,…) 按 provider 选线协议;缺省会落
  // anthropic,openai 系配置必须显式传 provider。
  body.provider = input.format;
  // 编辑已存 profile 时传 profile_id:api_key 留空时服务端从 DB 取已存 key 测试。
  if (input.id != null) body.profile_id = Number(input.id);
  delete body.id;
  delete body.name;
  delete body.streaming;
  delete body.rate_per_second;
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
      // 真实契约:失败也返回 200,body 里 ok:false + error 文本;HTTP 层错误
      // 只在请求格式坏掉时出现。成功与否以 body.ok 为准。
      const res = await api<{ ok?: boolean; error?: string; reply?: string }>("/api/llm/test", {
        method: "POST",
        body: JSON.stringify(testBodyOf(input)),
      });
      if (res.ok === true) return true;
      set({ error: res.error || "测试失败" });
      return false;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "测试失败" });
      return false;
    }
  },

  clearError: () => set({ error: null }),
}));
