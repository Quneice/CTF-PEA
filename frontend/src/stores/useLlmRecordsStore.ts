// stores/useLlmRecordsStore.ts — LLM 录制回放(列表/详情/任务选择器/按任务删除/录制开关)。
// server 契约(server/server.go + server/commands.go + db/commands.go):
// - GET /api/llm/records?model=&session=&task=&page=&size= → {records, total}(page 0 起;
//   session 为 LIKE 子串,task/model 为精确匹配)
// - GET /api/llm/records/{id} → 单条详情(含 request_body/response_body 与 provider 原文
//   raw_request/raw_response;旧记录无原文)
// - GET /api/llm/records/tasks → {tasks:[{task_id,count}]}(任务选择器,最近优先)
// - GET /api/llm/records/by-model?task= → {models:[ModelTokenStat]}(llm_usage 台账聚合)
// - DELETE /api/llm/records?task= → {deleted}(按精确 task_id 整删)
// - GET/PUT /api/settings:llm_record 键为录制开关(默认关;PUT 部分更新,响应回显全量)
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { LlmRecord, LlmRecordDetail } from "../lib/types";

export const LLM_PAGE_SIZES = [25, 50, 100];

export interface LlmTaskOption {
  taskId: string;
  count: number;
}

/** 按模型聚合的 token 用量(db.ModelTokenStat,camelCase 化)。 */
export interface ModelTokenStat {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** 列表 query 拼装(page 入参 1 起,server 0 起)。 */
export function llmRecordsQuery(params: {
  page: number;
  pageSize: number;
  session: string;
  model: string;
  task: string;
}): string {
  const qs = new URLSearchParams();
  qs.set("page", String(Math.max(0, params.page - 1)));
  qs.set("size", String(params.pageSize));
  if (params.session) qs.set("session", params.session);
  if (params.model) qs.set("model", params.model);
  if (params.task) qs.set("task", params.task);
  return qs.toString();
}

interface RawRecord {
  id?: number;
  ts?: string;
  model?: string;
  profile_name?: string;
  session_id?: string;
  task_id?: string;
  worker?: string;
  latency_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read?: number;
  cache_write?: number;
  status?: string;
  error?: string;
}

function mapRecord(r: RawRecord): LlmRecord {
  return {
    id: r.id ?? 0,
    ts: r.ts ?? "",
    model: r.model ?? "",
    profileName: r.profile_name ?? "",
    sessionId: r.session_id ?? "",
    taskId: r.task_id ?? "",
    worker: r.worker ?? "",
    latencyMs: r.latency_ms ?? 0,
    inputTokens: r.input_tokens ?? 0,
    outputTokens: r.output_tokens ?? 0,
    cacheRead: r.cache_read ?? 0,
    cacheWrite: r.cache_write ?? 0,
    status: r.status ?? "",
    error: r.error,
  };
}

function mapDetail(r: RawRecordDetail): LlmRecordDetail {
  return {
    ...mapRecord(r),
    requestBody: r.request_body ?? "",
    responseBody: r.response_body ?? "",
    rawRequest: r.raw_request,
    rawResponse: r.raw_response,
  };
}

interface RawRecordDetail extends RawRecord {
  request_body?: string;
  response_body?: string;
  raw_request?: string;
  raw_response?: string;
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

interface LlmRecordsState {
  items: LlmRecord[];
  total: number;
  /** UI 页码,1 起 */
  page: number;
  pageSize: number;
  /** 会话搜索输入值(未生效) */
  session: string;
  /** 已生效会话关键字 */
  sessionQuery: string;
  /** 模型精确筛选 */
  model: string;
  /** 任务筛选(llm_records.task_id) */
  pickedTask: string;
  tasks: LlmTaskOption[];
  loading: boolean;
  error: string | null;
  /** 录制开关(settings.llm_record,默认关) */
  recordEnabled: boolean;
  recordBusy: boolean;
  selected: LlmRecord | null;
  detail: LlmRecordDetail | null;
  detailLoading: boolean;
  /** 归一化视图 / provider HTTP 原文视图(旧记录无原文) */
  rawView: boolean;
  /** 选中任务后按模型 token 汇总(by-model 台账) */
  models: ModelTokenStat[];
  /** models 描述的任务 id(详情面板标题用) */
  modelsTask: string;
  modelsLoading: boolean;
  load: () => Promise<void>;
  loadTasks: () => Promise<void>;
  loadRecordEnabled: () => Promise<void>;
  /** 按模型 token 汇总;缺省用当前任务筛选,无任务不发请求 */
  loadModels: (task?: string) => Promise<void>;
  /** PUT /api/settings {llm_record};失败回退并返回 false */
  setRecording: (on: boolean) => Promise<boolean>;
  /** 选中行 → 懒加载详情;传 null 关闭 */
  select: (rec: LlmRecord | null) => Promise<void>;
  setRawView: (v: boolean) => void;
  /** 仅更新会话输入框 */
  setSession: (v: string) => void;
  /** 生效会话关键字:重置页码并拉取 */
  search: (v: string) => Promise<void>;
  setModel: (v: string) => Promise<void>;
  setPickedTask: (v: string) => Promise<void>;
  setPage: (page: number) => Promise<void>;
  setPageSize: (size: number) => Promise<void>;
  /** 删除当前任务的全部录制并清筛选;未选任务返回 false */
  deletePickedTask: () => Promise<boolean>;
  /** 清空本地状态并作废在途响应(过期响应守卫) */
  reset: () => void;
}

export const useLlmRecordsStore = create<LlmRecordsState>()((set, get) => {
  // 过期响应守卫:列表筛选/翻页与详情快速度点行 A→B 时,慢的旧响应直接丢弃
  // (先例 useFindingDetailStore:seq 闭包,落地前比对)
  let listSeq = 0;
  let detailSeq = 0;

  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    session: "",
    sessionQuery: "",
    model: "",
    pickedTask: "",
    tasks: [],
    loading: false,
    error: null,
    recordEnabled: false,
    recordBusy: false,
    selected: null,
    detail: null,
    detailLoading: false,
    rawView: false,
    models: [],
    modelsTask: "",
    modelsLoading: false,

    load: async () => {
      const request = ++listSeq;
      set({ loading: true, error: null });
      try {
        const qs = llmRecordsQuery({
          page: get().page,
          pageSize: get().pageSize,
          session: get().sessionQuery,
          model: get().model,
          task: get().pickedTask,
        });
        const r = await api<{ records: RawRecord[]; total: number }>(`/api/llm/records?${qs}`);
        if (request !== listSeq) return; // 期间筛选/页码已再变,旧响应作废
        set({ items: (r.records ?? []).map(mapRecord), total: r.total ?? 0, loading: false });
      } catch (e) {
        if (request !== listSeq) return;
        set({ loading: false, error: errorMessage(e, "加载失败") });
      }
    },

    loadTasks: async () => {
      try {
        const r = await api<{ tasks: { task_id?: string; count?: number }[] }>("/api/llm/records/tasks");
        set({
          tasks: (r.tasks ?? []).map((t) => ({ taskId: t.task_id ?? "", count: t.count ?? 0 })),
        });
      } catch (e) {
        set({ error: errorMessage(e, "任务列表加载失败") });
      }
    },

    loadRecordEnabled: async () => {
      try {
        const s = await api<{ llm_record?: boolean }>("/api/settings");
        set({ recordEnabled: !!s.llm_record });
      } catch {
        // 开关读取失败保持默认关,不打断页面
      }
    },

    setRecording: async (on) => {
      set({ recordBusy: true, recordEnabled: on, error: null }); // 乐观更新
      try {
        const s = await api<{ llm_record?: boolean }>("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ llm_record: on }),
        });
        set({ recordEnabled: !!s.llm_record, recordBusy: false });
        return true;
      } catch (e) {
        set({ recordEnabled: !on, recordBusy: false, error: errorMessage(e, "录制开关设置失败") });
        return false;
      }
    },

    loadModels: async (task) => {
      const target = (task ?? get().pickedTask).trim();
      if (!target) {
        set({ models: [], modelsTask: "" });
        return;
      }
      set({ modelsLoading: true, error: null });
      try {
        const r = await api<{
          models: { model?: string; calls?: number; input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; cache_write_tokens?: number }[];
        }>(`/api/llm/records/by-model?task=${encodeURIComponent(target)}`);
        set({
          models: (r.models ?? []).map((m) => ({
            model: m.model ?? "",
            calls: m.calls ?? 0,
            inputTokens: m.input_tokens ?? 0,
            outputTokens: m.output_tokens ?? 0,
            cacheReadTokens: m.cache_read_tokens ?? 0,
            cacheWriteTokens: m.cache_write_tokens ?? 0,
          })),
          modelsTask: target,
          modelsLoading: false,
        });
      } catch (e) {
        set({ modelsLoading: false, error: errorMessage(e, "模型用量加载失败") });
      }
    },

    select: async (rec) => {
      const request = ++detailSeq;
      if (!rec) {
        set({ selected: null, detail: null, detailLoading: false });
        return;
      }
      set({ selected: rec, detail: null, detailLoading: true });
      // 详情面板顺带按该记录所属任务刷新 token 台账(无任务则跟随当前筛选)
      void get().loadModels(rec.taskId || get().pickedTask);
      try {
        const d = await api<RawRecordDetail>(`/api/llm/records/${rec.id}`);
        if (request !== detailSeq) return; // 已切换选中行,慢的旧详情作废
        set({ detail: mapDetail(d), detailLoading: false });
      } catch (e) {
        if (request !== detailSeq) return;
        set({ detailLoading: false, error: errorMessage(e, "详情加载失败") });
      }
    },

    setRawView: (v) => set({ rawView: v }),

    setSession: (v) => set({ session: v }),

    search: async (v) => {
      set({ session: v, sessionQuery: v.trim(), page: 1 });
      await get().load();
    },

    setModel: async (v) => {
      set({ model: v.trim(), page: 1 });
      await get().load();
    },

    setPickedTask: async (v) => {
      set({ pickedTask: v, page: 1 });
      await get().load();
      await get().loadModels();
    },

    setPage: async (page) => {
      set({ page: Math.max(1, page) });
      await get().load();
    },

    setPageSize: async (size) => {
      set({ pageSize: Math.max(1, size), page: 1 });
      await get().load();
    },

    deletePickedTask: async () => {
      const task = get().pickedTask;
      if (!task) return false;
      set({ error: null });
      try {
        await api<{ deleted: number }>(`/api/llm/records?task=${encodeURIComponent(task)}`, {
          method: "DELETE",
        });
        set({ pickedTask: "", page: 1, selected: null, detail: null });
        await Promise.all([get().load(), get().loadTasks()]);
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "删除失败") });
        return false;
      }
    },

    reset: () => {
      listSeq++; // 作废在途列表响应
      detailSeq++; // 作废在途详情响应
      set({
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        session: "",
        sessionQuery: "",
        model: "",
        pickedTask: "",
        tasks: [],
        loading: false,
        error: null,
        recordEnabled: false,
        recordBusy: false,
        selected: null,
        detail: null,
        detailLoading: false,
        rawView: false,
        models: [],
        modelsTask: "",
        modelsLoading: false,
      });
    },
  };
});
