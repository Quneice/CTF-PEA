// stores/useChatStore.ts — 自由对话多会话(ChatGPT 式,独立于任务探索图)。
// 契约(server/server.go:1043-1053 + conversations.go,grep 核实):
// - 列表:   GET  /api/conversations → {conversations:[db.Conversation + running]}
// - 历史:   GET  /api/conversations/{id}/messages             → 最新页 {items,cursor,running,hasMore}
//             GET  …?before=<earliest>&limit=200               → 更早一页(向上翻页)
// - 增量:   GET  /api/conversations/{id}/messages?since=<cursor> → {items,cursor,running,hasMore:false}
//             (cursor 轮询 1s,server 无逐会话 SSE 广播;running=false 即停并刷新列表,
//              让首条消息的 auto-title 落地)
// - 发送:   POST /api/conversations/{id}/messages {message, attachments?} → 202
//             (自由对话端点 = conversations 消息端点;409 busy;400 空消息;503 未配 LLM。
//              任务域对话 = POST /api/chat?task=,归 sessions tab 的 useSessionsStore,Ruling-2)
// - 停止:   POST /api/conversations/{id}/stop → {status:idle|stopping}(轮询等 server 复位)
// - 附件:   POST /api/chat/upload?scope=session&id=conv-{id}(multipart 字段 file,可重复)
//             先传后发:上传落 sessions/conv-<id>/uploads/,元数据随下条消息 POST
// - 更新:   PATCH /api/conversations/{id} {title|pinned}(rename/pin);
//             PATCH /api/conversations/{id}/profile {llm_profile_id}(null 清除)
// - 批量删: POST /api/conversations/delete/batch {ids}(server 上限 100,前端分块)
// 消息渲染复用 Activity 形状(server activityDTO → lib/activityMerge.mapActivity),
// 列表端点 detail 懒加载省略 → fetchDetail 按 seq 拉全量正文。
import { create } from "zustand";
import { isChatSelectableAgent } from "./agents/agentsDomain";
import { ApiError, api, apiBase, getApiToken } from "../lib/api";
import { mapActivity, mergeActivities } from "../lib/activityMerge";
import type { Activity, ChatAttachment, Conversation } from "../lib/types";

/** 尾帧轮询间隔(上游 1s;running 会话才轮) */
export const CONV_POLL_MS = 1000;
/** 会话列表轮询间隔(上游 2s;由页面持有定时器调 loadConversations) */
export const CONV_LIST_POLL_MS = 2000;
/** 历史页大小(server 默认/上限一致) */
export const CONV_HISTORY_PAGE = 200;
/** 批量删除单批上限(server maxConversationDeleteBatch) */
export const CONV_BATCH_DELETE = 100;

/** chat 页的 agent 精简视图(GET /api/agents → chatAgents = 非 builtin 或 role=assistant) */
export interface ChatAgent {
  key: string;
  name: string;
  description: string;
  role: string;
  builtin: boolean;
  enabled: boolean;
}

interface ConversationRaw {
  id?: unknown;
  agent_key?: unknown;
  title?: unknown;
  task_id?: unknown;
  llm_profile_id?: unknown;
  pinned?: unknown;
  pinned_at?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  running?: unknown;
}

/** server conversation JSON(snake_case)→ 桌面 camelCase;畸形返回 null。 */
export function mapConversation(raw: unknown): Conversation | null {
  if (raw == null || typeof raw !== "object") return null;
  const r = raw as ConversationRaw;
  const id = typeof r.id === "number" ? r.id : Number(r.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const pinnedAt = typeof r.pinned_at === "string" ? r.pinned_at : null;
  return {
    id,
    agentKey: typeof r.agent_key === "string" ? r.agent_key : "",
    title: typeof r.title === "string" ? r.title : "",
    taskId: typeof r.task_id === "number" && r.task_id > 0 ? r.task_id : undefined,
    llmProfileId: typeof r.llm_profile_id === "number" ? r.llm_profile_id : undefined,
    pinned: r.pinned === true || pinnedAt != null, // server pinned 由 pinned_at 派生
    pinnedAt,
    createdAt: typeof r.created_at === "string" ? r.created_at : "",
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : "",
    running: r.running === true,
  };
}

/** 置顶判定(pinned 列缺失时以 pinned_at 兜底,上游 conversationIsPinned 语义)。 */
export function conversationIsPinned(c: Conversation): boolean {
  return c.pinned === true || c.pinnedAt != null;
}

function mapChatAgent(raw: unknown): ChatAgent | null {
  if (raw == null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === "string" ? r.key : "";
  if (!key) return null;
  return {
    key,
    name: typeof r.name === "string" ? r.name : key,
    description: typeof r.description === "string" ? r.description : "",
    role: typeof r.role === "string" ? r.role : "",
    builtin: r.builtin === true,
    enabled: r.enabled !== false,
  };
}

interface MessagesResp {
  items?: unknown[];
  cursor?: number;
  running?: boolean;
  hasMore?: boolean;
}

interface BatchDeleteItem {
  id?: unknown;
  ok?: unknown;
  error?: unknown;
}

/** multipart 附件上传(api() 强设 JSON Content-Type,FormData 须走裸 fetch)。 */
async function uploadFiles(convId: number, files: File[]): Promise<ChatAttachment[]> {
  const fd = new FormData();
  for (const f of files) fd.append("file", f);
  const headers: Record<string, string> = {};
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiBase() + `/api/chat/upload?scope=session&id=${encodeURIComponent(`conv-${convId}`)}`, {
    method: "POST",
    headers,
    body: fd,
  });
  const body = (await res.json().catch(() => null)) as { attachments?: unknown } | null;
  if (!res.ok) {
    const message =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `附件上传失败(${res.status})`;
    throw new ApiError(res.status, "upload_failed", message);
  }
  return (Array.isArray(body?.attachments) ? body!.attachments : [])
    .map(mapAttachment)
    .filter((a): a is ChatAttachment => a !== null);
}

function mapAttachment(a: unknown): ChatAttachment | null {
  if (a == null || typeof a !== "object") return null;
  const r = a as Record<string, unknown>;
  if (typeof r.path !== "string" || !r.path) return null;
  return {
    name: typeof r.name === "string" ? r.name : r.path,
    path: r.path,
    size: typeof r.size === "number" ? r.size : 0,
    abs: typeof r.abs === "string" ? r.abs : undefined,
  };
}

interface ChatState {
  /** 会话列表(server 排序:置顶在前,其余按 updated_at DESC) */
  conversations: Conversation[];
  conversationsLoaded: boolean;
  /** 可对话 agent(新会话选择 + @提及候选) */
  agents: ChatAgent[];
  /** 当前打开的会话;null = 新对话草稿态 */
  activeId: number | null;
  /** 当前会话消息(server activityDTO → Activity;按 seq 去重升序) */
  messages: Activity[];
  /** 当前会话一轮进行中(server messages 响应的 running) */
  running: boolean;
  sending: boolean;
  uploading: boolean;
  /** 已上传待随下条消息发送的附件 */
  pendingAttachments: ChatAttachment[];
  loadingHistory: boolean;
  loadingMore: boolean;
  /** 更早历史是否还有(向上翻页) */
  hasMore: boolean;
  error: string | null;
  // ---- 列表域 ----
  loadConversations: () => Promise<void>;
  loadAgents: () => Promise<void>;
  createConversation: (agentKey: string, title?: string, llmProfileId?: number | null, taskId?: number | null) => Promise<Conversation | null>;
  renameConversation: (id: number, title: string) => Promise<boolean>;
  togglePinned: (id: number, pinned: boolean) => Promise<boolean>;
  updateProfile: (id: number, llmProfileId: number | null) => Promise<boolean>;
  /** 绑定/解绑探索任务(taskId=null 解绑);绑定后任务域工具才可用 */
  setConversationTask: (id: number, taskId: number | null) => Promise<boolean>;
  deleteConversation: (id: number) => Promise<boolean>;
  deleteConversations: (ids: number[]) => Promise<{ deleted: number; failed: { id: number; error: string }[] }>;
  // ---- 会话域 ----
  /** 打开会话:拉最新历史页;running 则启动 cursor 轮询(重复调用先停旧轮询) */
  open: (id: number) => Promise<void>;
  /** 向上翻一页更早历史 */
  loadEarlier: () => Promise<void>;
  /** 上传附件(先传后发:结果进 pendingAttachments) */
  uploadAttachments: (files: File[]) => Promise<boolean>;
  /** 发送消息:随带 pendingAttachments;成功清空,失败保留 */
  send: (text: string) => Promise<boolean>;
  /** 停止当前会话一轮(server 复位 running 后轮询自停) */
  stop: () => Promise<void>;
  /**
   * 恢复轮询:running=true 但循环已死时(回合中切页 close() 停轮询、running 保留;
   * 回到页面时挂载逻辑因 activeId 与 URL 一致跳过 open())重启轮询链,
   * 让 UI 重新跟上 server 的 running 真值。循环活着或非 running 态是 no-op。
   */
  resume: () => void;
  /** 懒加载一条消息全量正文(列表端点省略 detail);结果合并进 messages */
  fetchDetail: (seq: number) => Promise<string>;
  /** 关闭当前会话回到草稿态(清消息区与轮询,保留列表) */
  closeActive: () => void;
  /** 卸载:停轮询;保留列表与视图(Phase 1 close 语义) */
  close: () => void;
}

export const useChatStore = create<ChatState>()((set, get) => {
  // —— 非响应式句柄:轮询与游标归 store,组件只读切片 ——
  let listSeq = 0; // 列表过期响应守卫
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  let activeId: number | null = null;
  let cursor = 0; // 尾帧游标(最新已收 seq)
  let earliest = 0; // 历史上翻锚点(最早已收 seq)
  let loadingEarlier = false;

  const stopPoll = () => {
    if (pollTimer != null) clearTimeout(pollTimer);
    pollTimer = null;
    polling = false;
  };

  const mapItems = (items: unknown): Activity[] =>
    (Array.isArray(items) ? items : []).map(mapActivity).filter((a): a is Activity => a !== null);

  /** cursor 轮询一跳:增量合并;server 报 running=false → 停轮询 + 刷新列表(auto-title)。 */
  const tick = async () => {
    const id = activeId;
    if (id == null) {
      polling = false;
      return;
    }
    let keepPolling = true;
    try {
      const r = await api<MessagesResp>(`/api/conversations/${id}/messages?since=${cursor}`);
      if (activeId !== id) {
        polling = false;
        return;
      }
      const items = mapItems(r.items);
      if (items.length > 0) set({ messages: mergeActivities(get().messages, items) });
      if (typeof r.cursor === "number" && r.cursor > cursor) cursor = r.cursor;
      keepPolling = r.running === true;
      set({ running: keepPolling });
      if (!keepPolling) {
        polling = false;
        void get().loadConversations(); // 首条消息的 auto-title 可能已改名
        return;
      }
    } catch {
      /* 瞬时失败继续轮询(上游同语义) */
    }
    if (keepPolling && activeId === id) {
      pollTimer = setTimeout(() => void tick(), CONV_POLL_MS);
    } else {
      polling = false;
    }
  };

  const startPoll = () => {
    if (polling || activeId == null) return;
    polling = true;
    void tick();
  };

  const patchRow = (id: number, patch: Partial<Conversation>) => {
    set({ conversations: get().conversations.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  };

  return {
    conversations: [],
    conversationsLoaded: false,
    agents: [],
    activeId: null,
    messages: [],
    running: false,
    sending: false,
    uploading: false,
    pendingAttachments: [],
    loadingHistory: false,
    loadingMore: false,
    hasMore: false,
    error: null,

    loadConversations: async () => {
      const seq = ++listSeq;
      try {
        const r = await api<{ conversations?: unknown[] }>("/api/conversations");
        if (seq !== listSeq) return; // 过期响应丢弃
        const rows = (Array.isArray(r.conversations) ? r.conversations : [])
          .map(mapConversation)
          .filter((c): c is Conversation => c !== null);
        set({ conversations: rows, conversationsLoaded: true });
      } catch {
        // 瞬时轮询失败保留现状(上游同语义)
      }
    },

    loadAgents: async () => {
      try {
        const r = await api<{ agents?: unknown[] }>("/api/agents");
        const rows = (Array.isArray(r.agents) ? r.agents : [])
          .map(mapChatAgent)
          .filter((a): a is ChatAgent => a !== null)
          // 编排 builtin(goals/planner/mainagent/worker)是任务域,不进 chat 页;
          // 六个阶段 worker 允许直接对话。
          .filter(isChatSelectableAgent);
        set({ agents: rows });
      } catch {
        // agent 元数据是渲染增强,失败不阻塞会话
      }
    },

    createConversation: async (agentKey, title = "", llmProfileId = null, taskId = null) => {
      set({ error: null });
      try {
        const raw = await api<unknown>("/api/conversations", {
          method: "POST",
          body: JSON.stringify({ agent_key: agentKey, title, llm_profile_id: llmProfileId, task_id: taskId }),
        });
        const c = mapConversation(raw);
        if (!c) throw new ApiError(0, "bad_response", "会话创建失败");
        const rows = get().conversations;
        const at = rows.findIndex((r) => !conversationIsPinned(r)); // 非置顶区首位
        const insertAt = at < 0 ? rows.length : at;
        set({
          conversations: [...rows.slice(0, insertAt), { ...c, running: false }, ...rows.slice(insertAt)],
        });
        return c;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "会话创建失败" });
        return null;
      }
    },

    renameConversation: async (id, title) => {
      try {
        const raw = await api<unknown>(`/api/conversations/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ title }),
        });
        const c = mapConversation(raw);
        patchRow(id, c ? { title: c.title, updatedAt: c.updatedAt } : { title });
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "重命名失败" });
        return false;
      }
    },

    togglePinned: async (id, pinned) => {
      try {
        await api<unknown>(`/api/conversations/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ pinned }),
        });
        patchRow(id, { pinned });
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "置顶失败" });
        return false;
      }
    },

    updateProfile: async (id, llmProfileId) => {
      try {
        await api<unknown>(`/api/conversations/${id}/profile`, {
          method: "PATCH",
          body: JSON.stringify({ llm_profile_id: llmProfileId }),
        });
        patchRow(id, { llmProfileId: llmProfileId ?? undefined });
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "切换配置失败" });
        return false;
      }
    },

    setConversationTask: async (id, taskId) => {
      try {
        const raw = await api<unknown>(`/api/conversations/${id}/task`, {
          method: "PATCH",
          body: JSON.stringify({ task_id: taskId }),
        });
        const c = mapConversation(raw);
        patchRow(id, { taskId: c ? c.taskId : taskId ?? undefined, updatedAt: c?.updatedAt });
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "绑定任务失败" });
        return false;
      }
    },

    deleteConversation: async (id) => {
      try {
        await api(`/api/conversations/${id}`, { method: "DELETE" });
        set({ conversations: get().conversations.filter((c) => c.id !== id) });
        if (get().activeId === id) get().closeActive();
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "删除失败" });
        return false;
      }
    },

    deleteConversations: async (ids) => {
      const failed: { id: number; error: string }[] = [];
      const deleted = new Set<number>();
      for (let i = 0; i < ids.length; i += CONV_BATCH_DELETE) {
        const chunk = ids.slice(i, i + CONV_BATCH_DELETE);
        try {
          const r = await api<{ items?: BatchDeleteItem[] }>("/api/conversations/delete/batch", {
            method: "POST",
            body: JSON.stringify({ ids: chunk }),
          });
          for (const item of Array.isArray(r.items) ? r.items : []) {
            const id = typeof item.id === "number" ? item.id : Number(item.id);
            if (item.ok === true) deleted.add(id);
            else failed.push({ id, error: typeof item.error === "string" ? item.error : "conversation not found" });
          }
        } catch (e) {
          for (const id of chunk) {
            if (!deleted.has(id)) failed.push({ id, error: e instanceof ApiError ? e.message : "批量删除失败" });
          }
        }
      }
      set({ conversations: get().conversations.filter((c) => !deleted.has(c.id)) });
      const active = get().activeId;
      if (active != null && deleted.has(active)) get().closeActive();
      return { deleted: deleted.size, failed };
    },

    open: async (id) => {
      stopPoll();
      activeId = id;
      cursor = 0;
      earliest = 0;
      loadingEarlier = false;
      set({
        activeId: id,
        messages: [],
        running: false,
        sending: false,
        uploading: false,
        pendingAttachments: [],
        loadingHistory: true,
        loadingMore: false,
        hasMore: false,
        error: null,
      });
      try {
        // 无 since = 最新历史页(长线程的最终回答在末尾,打开即见)
        const r = await api<MessagesResp>(`/api/conversations/${id}/messages`);
        if (activeId !== id) return; // 期间已切换会话
        const items = mapItems(r.items);
        cursor = typeof r.cursor === "number" && r.cursor > 0 ? r.cursor : (items[items.length - 1]?.seq ?? 0);
        earliest = items[0]?.seq ?? 0;
        set({
          messages: mergeActivities([], items),
          hasMore: r.hasMore === true,
          running: r.running === true,
          loadingHistory: false,
        });
        if (r.running === true) startPoll();
      } catch (e) {
        if (activeId !== id) return;
        set({ loadingHistory: false, error: e instanceof ApiError ? e.message : "历史加载失败" });
      }
    },

    loadEarlier: async () => {
      const id = activeId;
      if (id == null || loadingEarlier || !get().hasMore || !earliest) return;
      loadingEarlier = true;
      set({ loadingMore: true });
      try {
        const r = await api<MessagesResp>(`/api/conversations/${id}/messages?before=${earliest}&limit=${CONV_HISTORY_PAGE}`);
        if (activeId !== id) return;
        const items = mapItems(r.items);
        if (items.length > 0) earliest = items[0].seq;
        set({ messages: mergeActivities(get().messages, items), hasMore: r.hasMore === true, loadingMore: false });
      } catch (e) {
        if (activeId === id) {
          set({ loadingMore: false, error: e instanceof ApiError ? e.message : "历史加载失败" });
        }
      } finally {
        loadingEarlier = false;
      }
    },

    uploadAttachments: async (files) => {
      const id = get().activeId;
      if (!id || files.length === 0 || get().uploading) return false;
      set({ uploading: true, error: null });
      try {
        const atts = await uploadFiles(id, files);
        if (get().activeId !== id) return false; // 挂起期间已切会话:旧附件不进新会话
        set({ pendingAttachments: [...get().pendingAttachments, ...atts], uploading: false });
        return true;
      } catch (e) {
        if (get().activeId !== id) return false; // 失败也只落在发起会话
        set({ uploading: false, error: e instanceof ApiError ? e.message : "附件上传失败" });
        return false;
      }
    },

    send: async (text) => {
      const s = get();
      const id = s.activeId;
      const trimmed = text.trim();
      if (!id || s.sending || s.running) return false;
      if (!trimmed && s.pendingAttachments.length === 0) return false;
      const atts = s.pendingAttachments;
      set({ sending: true, error: null });
      try {
        await api(`/api/conversations/${id}/messages`, {
          method: "POST",
          body: JSON.stringify({
            message: trimmed,
            attachments: atts.length > 0 ? atts : undefined,
          }),
        });
        if (get().activeId !== id) return false; // 挂起期间已切会话:发送意图作废,running 不挂到新会话
        // 202 后台跑一轮;轮询立即首跳把落库的人 turn 拉回来
        set({ sending: false, running: true, pendingAttachments: [] });
        startPoll();
        return true;
      } catch (e) {
        if (get().activeId !== id) return false; // 失败也只落在发起会话
        // 失败不清附件(与文本一起恢复,输入框文本由页面保留)
        set({ sending: false, error: e instanceof ApiError ? e.message : "发送失败" });
        return false;
      }
    },

    stop: async () => {
      const id = get().activeId;
      if (!id) return;
      try {
        await api(`/api/conversations/${id}/stop`, { method: "POST" });
        // 不立即复位 running:server cancel 后轮询一跳即见 running=false 并自停(上游语义)。
        // 若轮询已死(回合中切页 close() 的死区),startPoll 重启链路;循环活着则是 no-op。
        if (get().activeId === id) startPoll();
      } catch (e) {
        if (get().activeId === id) set({ error: e instanceof ApiError ? e.message : "停止失败" });
      }
    },

    resume: () => {
      if (get().running) startPoll();
    },

    fetchDetail: async (seq) => {
      const id = activeId;
      if (id == null) return "";
      try {
        const r = await api<{ detail?: unknown }>(`/api/conversations/${id}/messages/${seq}`);
        if (activeId !== id) return ""; // 挂起期间已切会话:旧正文不污染新会话同 seq 消息
        const detail = typeof r.detail === "string" ? r.detail : "";
        set({ messages: get().messages.map((m) => (m.seq === seq ? { ...m, detail } : m)) });
        return detail;
      } catch {
        return "";
      }
    },

    closeActive: () => {
      stopPoll();
      activeId = null;
      cursor = 0;
      earliest = 0;
      set({
        activeId: null,
        messages: [],
        running: false,
        sending: false,
        uploading: false,
        pendingAttachments: [],
        loadingHistory: false,
        loadingMore: false,
        hasMore: false,
        error: null,
      });
    },

    close: () => {
      stopPoll(); // 卸载只停轮询;列表与视图保留(切回不闪烁)
    },
  };
});
