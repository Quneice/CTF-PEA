// stores/useNotifyStore.ts — 通知渠道配置(meta/渠道 CRUD/测试发送/全局设置/投递记录与重试/渠道表单草稿)。
// 纯函数与字段表拆在同目录 notify/notifyFields.ts(字段表/解析器/config+filter 构造)。
// server 契约(逐一 grep 核实:server/server.go 路由注册 + server/notify_api.go + db/notification.go):
// - GET   /api/notify/meta → {kinds:[{kind,default_rate_per_min,secret_keys}],enabled,public_base_url,
//           digest_interval_min,defaults:{digest_interval_min},stats:{channels,channels_on,pending,failed,
//           sent_today,backlog_age_ms}}
// - GET   /api/notify/channels → {channels:[notifyChannelDTO]}(config 凭据字段为 "__masked__[:…尾6位]";
//           filter 为 notify.Filter(snake_case);secret_keys 告知哪些字段渲染密码框)
// - POST  /api/notify/channels body {name,kind,mode,enabled,config,filter,rate_per_min} → {id}
// - PATCH /api/notify/channels/{id} 同 body(指针字段,只提交要改的);掩码值原样回传 = 保留库中原值
// - DELETE /api/notify/channels/{id} → {ok}
// - POST  /api/notify/channels/{id}/test → {ok,latency_ms}(同步直发;502 = 渠道原始错误,如实展示)
// - GET   /api/notify/deliveries?channel_id&state&page&page_size → {deliveries,total,page,page_size}
// - POST  /api/notify/deliveries/{id}/retry → {ok}(失败投递重新入队)
// - PUT   /api/settings(body 含 notify_enabled / notify_public_base_url / notify_digest_interval_min)
// 渠道字段表(components/notify/ChannelFields.tsx 渲染):前端持有各 kind 字段定义,
// secret 框由 meta.kinds[].secret_keys 驱动 ——「meta 驱动动态字段」即此两层。
import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import type { Delivery, NotifyChannel } from "../lib/types";
import {
  channelBody,
  emptyForm,
  errorMessage,
  type ChannelForm,
} from "./notify/notifyFields";

// ---- meta 视图(camelCase)----

export interface NotifyKind {
  kind: string;
  defaultRatePerMin: number;
  secretKeys: string[];
}

export interface NotifyStats {
  channels: number;
  channelsOn: number;
  pending: number;
  failed: number;
  sentToday: number;
  backlogAgeMs: number;
}

export interface NotifyMeta {
  kinds: NotifyKind[];
  enabled: boolean;
  publicBaseUrl: string;
  digestIntervalMin: number;
  defaultDigestMin: number;
  stats: NotifyStats;
}

// ---- 原始 payload(snake_case)----

interface RawKind {
  kind?: string;
  default_rate_per_min?: number;
  secret_keys?: string[];
}

interface RawStats {
  channels?: number;
  channels_on?: number;
  pending?: number;
  failed?: number;
  sent_today?: number;
  backlog_age_ms?: number;
}

interface RawMeta {
  kinds?: RawKind[];
  enabled?: boolean;
  public_base_url?: string;
  digest_interval_min?: number;
  defaults?: { digest_interval_min?: number };
  stats?: RawStats;
}

interface RawChannel {
  id?: number;
  name?: string;
  kind?: string;
  enabled?: boolean;
  mode?: string;
  config?: Record<string, unknown>;
  filter?: Record<string, unknown>;
  rate_per_min?: number;
  created_at?: string;
  updated_at?: string;
  secret_keys?: string[];
}

interface RawDelivery {
  id?: number;
  finding_id?: string;
  event_kind?: string;
  channel_id?: number;
  channel_name?: string;
  channel_kind?: string;
  state?: string;
  attempts?: number;
  last_error?: string;
  batch_id?: number | null;
  created_at?: string;
  sent_at?: string | null;
  next_attempt_at?: string;
  title?: string;
  severity?: string;
}

/** 投递列表查询条件(null/空串 = 不过滤)。 */
export interface DeliveriesQuery {
  channelId: number | null;
  state: string;
  page: number;
}

const DELIVERY_STATES = ["pending", "sending", "sent", "failed", "skipped"] as const;
const PAGE_SIZE = 50;

// ---- 映射 ----

function mapKind(k: RawKind): NotifyKind {
  return { kind: k.kind ?? "", defaultRatePerMin: k.default_rate_per_min ?? 0, secretKeys: k.secret_keys ?? [] };
}

function mapStats(s: RawStats): NotifyStats {
  return {
    channels: s.channels ?? 0,
    channelsOn: s.channels_on ?? 0,
    pending: s.pending ?? 0,
    failed: s.failed ?? 0,
    sentToday: s.sent_today ?? 0,
    backlogAgeMs: s.backlog_age_ms ?? 0,
  };
}

function mapChannel(c: RawChannel): NotifyChannel {
  const f = c.filter ?? {};
  return {
    id: c.id ?? 0,
    name: c.name ?? "",
    kind: c.kind ?? "",
    enabled: !!c.enabled,
    mode: c.mode === "digest" ? "digest" : "realtime",
    config: c.config ?? {},
    filter: {
      minSeverity: typeof f.min_severity === "string" ? f.min_severity : "",
      taskIds: Array.isArray(f.task_ids) ? (f.task_ids as number[]) : [],
      assetIds: Array.isArray(f.asset_ids) ? (f.asset_ids as number[]) : [],
      vulnclassInclude: Array.isArray(f.vulnclass_include) ? (f.vulnclass_include as string[]) : [],
      vulnclassExclude: Array.isArray(f.vulnclass_exclude) ? (f.vulnclass_exclude as string[]) : [],
      onStatusChange: f.on_status_change === true,
    },
    ratePerMin: c.rate_per_min ?? 0,
    createdAt: c.created_at ?? "",
    updatedAt: c.updated_at ?? "",
    secretKeys: c.secret_keys ?? [],
  };
}

function mapDelivery(d: RawDelivery): Delivery {
  return {
    id: d.id ?? 0,
    findingId: d.finding_id ?? "",
    eventKind: d.event_kind ?? "",
    channelId: d.channel_id ?? 0,
    channelName: d.channel_name ?? "",
    channelKind: d.channel_kind ?? "",
    state: (DELIVERY_STATES as readonly string[]).includes(d.state ?? "")
      ? (d.state as Delivery["state"])
      : "pending",
    attempts: d.attempts ?? 0,
    lastError: d.last_error ?? "",
    batchId: d.batch_id ?? undefined,
    createdAt: d.created_at ?? "",
    sentAt: d.sent_at ?? undefined,
    nextAttemptAt: d.next_attempt_at ?? "",
    title: d.title ?? "",
    severity: d.severity ?? "",
  };
}

// ---- 编辑草稿 ----

/** 渠道编辑回填:camelCase filter 转回文本字段;config(含掩码)原样进表单。 */
export function formFromChannel(c: NotifyChannel): ChannelForm {
  const f = c.filter;
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    mode: c.mode,
    enabled: c.enabled,
    ratePerMin: String(c.ratePerMin ?? ""),
    config: { ...c.config },
    minSeverity: f.minSeverity ?? "",
    includeText: (f.vulnclassInclude ?? []).join("\n"),
    excludeText: (f.vulnclassExclude ?? []).join("\n"),
    taskIDsText: (f.taskIds ?? []).join(","),
    assetIDsText: (f.assetIds ?? []).join(","),
    onStatusChange: f.onStatusChange ?? false,
  };
}

// ---- 全局设置 patch ----

export interface GlobalSettingsPatch {
  enabled?: boolean;
  publicBaseUrl?: string;
  digestMin?: number;
}

interface NotifyState {
  // meta + 渠道列表
  meta: NotifyMeta | null;
  channels: NotifyChannel[];
  loading: boolean;
  error: string | null;
  saving: boolean;
  globalSaving: boolean;

  // 渠道编辑草稿(抽屉;null = 关闭)
  draft: ChannelForm | null;
  /** 测试发送中的渠道 id(null = 没有在测) */
  testingId: number | null;

  // 投递记录
  deliveries: Delivery[];
  deliveriesTotal: number;
  deliveriesLoading: boolean;
  deliveriesQuery: DeliveriesQuery;
  /** 正在重试的投递 id(null = 没有) */
  retryingId: number | null;

  load: () => Promise<void>;
  /** 打开渠道编辑抽屉(ch=null 新建,kind 取 meta 首个类型) */
  openDraft: (ch: NotifyChannel | null) => void;
  /** 关闭抽屉并丢弃草稿 */
  closeDraft: () => void;
  /** 局部更新草稿 */
  setDraft: (patch: Partial<ChannelForm>) => void;
  /** 更新草稿的单个 config 字段 */
  setDraftConfig: (key: string, value: unknown) => void;
  /** 切换渠道类型:换类型 = 换一套凭据字段,config 整套重置(不能把旧配置合并进来) */
  setDraftKind: (kind: string) => void;
  /** meta 驱动:某类型的凭据键(meta.kinds[].secret_keys;未知类型空数组) */
  secretKeysFor: (kind: string) => string[];
  /** 保存草稿(id=null POST;否则 PATCH);名称服务端必填 */
  saveDraft: () => Promise<boolean>;
  /** 用当前保存的配置发测试消息 → 成功返回 latency_ms,失败 null(error 落地) */
  testChannel: (id: number) => Promise<number | null>;
  deleteChannel: (id: number) => Promise<boolean>;
  /** 行内开关:仅提交 enabled 的 PATCH */
  toggleChannelEnabled: (ch: NotifyChannel) => Promise<boolean>;
  /** 全局设置(notify_* 键)→ 成功后同步本地 meta */
  saveGlobals: (patch: GlobalSettingsPatch) => Promise<boolean>;
  /** 拉投递列表(不传参 = 用当前查询条件) */
  loadDeliveries: (q?: Partial<DeliveriesQuery>) => Promise<void>;
  /** 合并查询条件并重拉 */
  setDeliveriesQuery: (patch: Partial<DeliveriesQuery>) => Promise<void>;
  /** 失败投递重新入队 → 重拉列表 */
  retryDelivery: (id: number) => Promise<boolean>;
  reset: () => void;
}

export const useNotifyStore = create<NotifyState>()((set, get) => {
  let listSeq = 0;
  let deliveriesSeq = 0;

  return {
    meta: null,
    channels: [],
    loading: false,
    error: null,
    saving: false,
    globalSaving: false,
    draft: null,
    testingId: null,
    deliveries: [],
    deliveriesTotal: 0,
    deliveriesLoading: false,
    deliveriesQuery: { channelId: null, state: "", page: 1 },
    retryingId: null,

    load: async () => {
      const request = ++listSeq;
      set({ loading: true, error: null });
      try {
        const r = await api<RawMeta>("/api/notify/meta");
        if (request !== listSeq) return;
        set({
          meta: {
            kinds: (r.kinds ?? []).map(mapKind),
            enabled: r.enabled ?? true,
            publicBaseUrl: r.public_base_url ?? "",
            digestIntervalMin: r.digest_interval_min ?? 0,
            defaultDigestMin: r.defaults?.digest_interval_min ?? 0,
            stats: mapStats(r.stats ?? {}),
          },
          loading: false,
        });
      } catch (e) {
        if (request !== listSeq) return;
        set({ loading: false, error: errorMessage(e, "通知设置加载失败") });
        return;
      }
      // 渠道列表失败要报出来:静默失败会显示成「一个渠道都没有」,比直接报错更让人慌。
      try {
        const r = await api<{ channels?: RawChannel[] }>("/api/notify/channels");
        if (request !== listSeq) return;
        set({ channels: (r.channels ?? []).map(mapChannel) });
      } catch (e) {
        if (request !== listSeq) return;
        set({ error: errorMessage(e, "渠道列表加载失败") });
      }
    },

    openDraft: (ch) => {
      if (ch) {
        set({ draft: formFromChannel(ch), error: null });
        return;
      }
      const kinds = get().meta?.kinds ?? [];
      set({ draft: emptyForm(kinds[0]?.kind ?? "dingtalk"), error: null });
    },

    closeDraft: () => set({ draft: null, testingId: null }),

    setDraft: (patch) => set((s) => (s.draft ? { draft: { ...s.draft, ...patch } } : s)),

    setDraftConfig: (key, value) =>
      set((s) => (s.draft ? { draft: { ...s.draft, config: { ...s.draft.config, [key]: value } } } : s)),

    setDraftKind: (kind) =>
      set((s) => (s.draft ? { draft: { ...s.draft, kind, config: {} } } : s)),

    secretKeysFor: (kind) => get().meta?.kinds.find((k) => k.kind === kind)?.secretKeys ?? [],

    saveDraft: async () => {
      const draft = get().draft;
      if (!draft) return false;
      if (!draft.name.trim()) {
        set({ error: "渠道名称不能为空" });
        return false;
      }
      const editing = draft.id != null && draft.id > 0;
      set({ saving: true, error: null });
      try {
        const body = JSON.stringify(channelBody(draft));
        if (editing) {
          await api(`/api/notify/channels/${draft.id}`, { method: "PATCH", body });
        } else {
          await api("/api/notify/channels", { method: "POST", body });
        }
        set({ saving: false, draft: null });
        await get().load();
        return true;
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "渠道保存失败") });
        return false;
      }
    },

    testChannel: async (id) => {
      set({ testingId: id, error: null });
      try {
        const r = await api<{ ok?: boolean; latency_ms?: number }>(`/api/notify/channels/${id}/test`, { method: "POST" });
        set({ testingId: null });
        return r.latency_ms ?? 0;
      } catch (e) {
        // server 把渠道返回的原始错误如实回传,这是排查配置的唯一线索,原样落地展示。
        set({ testingId: null, error: e instanceof ApiError ? e.message : "测试发送失败" });
        return null;
      }
    },

    deleteChannel: async (id) => {
      set({ error: null });
      try {
        await api(`/api/notify/channels/${id}`, { method: "DELETE" });
        if (get().draft?.id === id) set({ draft: null });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "渠道删除失败") });
        return false;
      }
    },

    toggleChannelEnabled: async (ch) => {
      set({ error: null });
      try {
        await api(`/api/notify/channels/${ch.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !ch.enabled }) });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "开关更新失败") });
        return false;
      }
    },

    saveGlobals: async (patch) => {
      set({ globalSaving: true, error: null });
      const body: Record<string, unknown> = {};
      if (patch.enabled != null) body.notify_enabled = patch.enabled;
      if (patch.publicBaseUrl != null) body.notify_public_base_url = patch.publicBaseUrl.trim();
      if (patch.digestMin != null && patch.digestMin > 0) body.notify_digest_interval_min = patch.digestMin;
      try {
        await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
        // 本地同步 meta,免得为了一个开关重拉全页
        set((s) => ({
          globalSaving: false,
          meta: s.meta
            ? {
                ...s.meta,
                enabled: patch.enabled != null ? patch.enabled : s.meta.enabled,
                publicBaseUrl: patch.publicBaseUrl != null ? patch.publicBaseUrl.trim() : s.meta.publicBaseUrl,
                digestIntervalMin: patch.digestMin != null && patch.digestMin > 0 ? patch.digestMin : s.meta.digestIntervalMin,
              }
            : s.meta,
        }));
        return true;
      } catch (e) {
        set({ globalSaving: false, error: errorMessage(e, "全局设置保存失败") });
        return false;
      }
    },

    loadDeliveries: async (q) => {
      const query: DeliveriesQuery = { ...get().deliveriesQuery, ...(q ?? {}) };
      const request = ++deliveriesSeq;
      const params = new URLSearchParams({ page: String(query.page), page_size: String(PAGE_SIZE) });
      if (query.channelId != null) params.set("channel_id", String(query.channelId));
      if (query.state) params.set("state", query.state);
      set({ deliveriesLoading: true, deliveriesQuery: query, error: null });
      try {
        const r = await api<{ deliveries?: RawDelivery[]; total?: number }>(`/api/notify/deliveries?${params.toString()}`);
        if (request !== deliveriesSeq) return;
        set({ deliveries: (r.deliveries ?? []).map(mapDelivery), deliveriesTotal: r.total ?? 0, deliveriesLoading: false });
      } catch (e) {
        if (request !== deliveriesSeq) return;
        set({ deliveriesLoading: false, deliveries: [], error: errorMessage(e, "投递记录加载失败") });
      }
    },

    setDeliveriesQuery: async (patch) => {
      await get().loadDeliveries(patch);
    },

    retryDelivery: async (id) => {
      set({ retryingId: id, error: null });
      try {
        await api(`/api/notify/deliveries/${id}/retry`, { method: "POST" });
        set({ retryingId: null });
        await get().loadDeliveries();
        return true;
      } catch (e) {
        set({ retryingId: null, error: errorMessage(e, "重试失败") });
        return false;
      }
    },

    reset: () => {
      listSeq++;
      deliveriesSeq++;
      set({
        meta: null,
        channels: [],
        loading: false,
        error: null,
        saving: false,
        globalSaving: false,
        draft: null,
        testingId: null,
        deliveries: [],
        deliveriesTotal: 0,
        deliveriesLoading: false,
        deliveriesQuery: { channelId: null, state: "", page: 1 },
        retryingId: null,
      });
    },
  };
});

// ---- 公共 API 再导出(组件/测试统一从 useNotifyStore 导入)----
export { channelBody, emptyForm, parseIDs, parseKeywords } from "./notify/notifyFields";
export type { ChannelForm } from "./notify/notifyFields";
