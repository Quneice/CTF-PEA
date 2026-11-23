// stores/useSessionsStore.ts — 会话 tab 数据面(会话树 + SSE 活动流 + 意图控制)。
// 可靠性模型(语义对照 up:sessions-tab.tsx,桌面版收敛为单 store):
// - 单条任务级 SSE:openSSE('/api/exploration/activity/stream?task=<id>', …,
//   {since: <history snapshot_cursor>})。历史覆盖 id≤cursor,直播覆盖 id>cursor,
//   经 mergeActivities 按 seq 去重 → 刷新/切 tab/断线重连不丢不重。
// - 原生 EventSource 断线自动重连带 Last-Event-ID;store 另在 onError 里以
//   since=最后 seq 显式重建(双保险,重放帧被去重),断开状态 sseLive 可见。
// - 历史:GET /exploration/activity/history?task=&session=&before=&limit=
//   (session 键 = main:<seg> | plan | intent:<ID>;before=earliestSeq 向上翻页)。
// 契约(server/server.go,已 grep 核实):
// - 发送:POST /api/chat?task=<id> {message, attachments?, seg?}(server 无
//   POST /api/tasks/{id}/chat 路由,任务域对话与 Phase 1 chatStore 同端点)
// - 附件:POST /api/chat/upload?scope=task&id=<taskId> multipart 字段 file
// - 停止:POST /api/tasks/{id}/chat/stop;状态:GET /api/tasks/{id}/chat/status
// - 意图:GET /api/exploration/intents?task=;控制 POST /api/tasks/{id}/intents/{iid}/control
//   body {action, reason?, mode?},action 接受 pause|resume|cancel(任务级仅 pause|resume)
// - 新分段:POST /api/exploration/main-session/new?task=
import { create } from "zustand";
import { ApiError, api, apiBase, getApiToken } from "../lib/api";
import { emptySplit, mapActivity, mergeActivities, sessionKeyOf, splitSessions, type SessionsSplit } from "../lib/activityMerge";
import { openSSE } from "../lib/sse";
import type { Activity, ChatAttachment } from "../lib/types";

/** 历史页大小(server 上限 500) */
export const HISTORY_PAGE = 200;
/** 断线显式重建延时(原生重连之外的双保险) */
export const SSE_RECONNECT_MS = 1000;
/** 意图列表轮询间隔 */
const INTENTS_POLL_MS = 5000;
/** 主 Agent 对话状态轮询间隔 */
const CHAT_STATUS_POLL_MS = 2000;

export interface MainSeg {
  seq: number;
  createdAt: string;
}

export interface IntentNode {
  id: string;
  payload: string;
  state: string;
  origin: string;
  ts: string;
  inherited: boolean;
  sourceTaskId?: string;
  deleteReason?: string;
}

/** 单会话翻页/未读元数据;活动本体存 activities + sessions 分树,此处不重复存。 */
export interface SessionMeta {
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  earliestSeq: number;
  unread: number;
  lastTs: string;
  error?: string;
}

function emptyMeta(): SessionMeta {
  return { loaded: false, loading: false, loadingMore: false, hasMore: false, earliestSeq: 0, unread: 0, lastTs: "" };
}

function mapIntent(n: unknown): IntentNode | null {
  if (n == null || typeof n !== "object") return null;
  const r = n as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id : undefined;
  if (!id) return null;
  return {
    id,
    payload: typeof r.payload === "string" ? r.payload : "",
    state: typeof r.state === "string" ? r.state : "",
    origin: typeof r.origin === "string" ? r.origin : "",
    ts: typeof r.ts === "string" ? r.ts : "",
    inherited: r.inherited === true,
    sourceTaskId: typeof r.source_task_id === "string" ? r.source_task_id : undefined,
    deleteReason: typeof r.delete_reason === "string" ? r.delete_reason : undefined,
  };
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

/** server history 响应;兼容退化成裸数组的响应(测试桩)。 */
interface HistoryResp {
  items?: unknown[];
  snapshot_cursor?: number;
  earliest_cursor?: number;
  has_more?: boolean;
}

function normalizeHistory(r: unknown): HistoryResp {
  if (Array.isArray(r)) return { items: r };
  if (r != null && typeof r === "object") return r as HistoryResp;
  return {};
}

/** multipart 附件上传(api() 会强设 JSON Content-Type,FormData 须走裸 fetch)。 */
async function uploadFiles(taskId: string, files: File[]): Promise<ChatAttachment[]> {
  const fd = new FormData();
  for (const f of files) fd.append("file", f);
  const headers: Record<string, string> = {};
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiBase() + `/api/chat/upload?scope=task&id=${encodeURIComponent(taskId)}`, {
    method: "POST",
    headers,
    body: fd,
  });
  const body = (await res.json().catch(() => null)) as { attachments?: unknown } | null;
  if (!res.ok) {
    const message = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error
      : `附件上传失败(${res.status})`;
    throw new Error(message);
  }
  return (Array.isArray(body?.attachments) ? body!.attachments : [])
    .map(mapAttachment)
    .filter((a): a is ChatAttachment => a !== null);
}

interface SessionsState {
  taskId: string | null;
  /** 当前选中会话键(main:<seg> | plan | intent:<id>) */
  activeKey: string;
  mainSegs: MainSeg[];
  currentSeg: number;
  /** 会话键 → 翻页/未读元数据 */
  meta: Record<string, SessionMeta>;
  /** 全任务活动流(按 seq 去重升序) */
  activities: Activity[];
  /** 会话分树(main/plan/system + intents 子会话) */
  sessions: SessionsSplit;
  intents: IntentNode[];
  /** 实时流连接状态 */
  sseLive: boolean;
  /** 主 Agent 对话进行中(null=未探明) */
  chatRunning: boolean | null;
  sending: boolean;
  stopping: boolean;
  controllingId: string | null;
  creatingMain: boolean;
  error: string | null;
  /** 进入任务:拉分段/意图/状态 + 首页历史 + 打开任务级 SSE(重复调用先关旧流) */
  open: (taskId: string) => Promise<void>;
  /** 关闭流与轮询并重置(任务切换/卸载) */
  close: () => void;
  /** 选中会话:清未读,未加载则懒加载首页历史 */
  select: (key: string) => void;
  /** 会话历史:省略 before 拉最新页;传最早 seq 向上翻一页 */
  loadHistory: (session: string, before?: number) => Promise<void>;
  refreshIntents: () => Promise<void>;
  /** 新建主会话分段(旧段保留为只读历史) */
  newMainSession: () => Promise<boolean>;
  /** 主会话发消息:有附件先 upload 再 POST /api/chat?task= */
  sendMessage: (text: string, files?: File[]) => Promise<boolean>;
  stopChat: () => Promise<void>;
  /** 意图级控制:pause|resume|cancel(cancel 必填原因,hard=真删除) */
  controlIntent: (
    intentId: string,
    action: "pause" | "resume" | "cancel",
    opts?: { reason?: string; hard?: boolean },
  ) => Promise<boolean>;
}

export const useSessionsStore = create<SessionsState>()((set, get) => {
  // —— 非响应式句柄:SSE 生命周期归 store,组件只读切片 ——
  let unsub: (() => void) | null = null;
  let streamStarted = false; // 本次 open 周期内是否已开过流(历史重试后补开)
  let cursor = 0; // 最后收到的活动 seq(重连 since 游标)
  let snapshotCursor = 0; // 任务级快照游标(历史与直播的无缝交点)
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let intentsTimer: ReturnType<typeof setInterval> | null = null;
  let statusTimer: ReturnType<typeof setInterval> | null = null;
  const loadingKeys = new Set<string>();

  const clearTimers = () => {
    if (reconnectTimer != null) clearTimeout(reconnectTimer);
    if (intentsTimer != null) clearInterval(intentsTimer);
    if (statusTimer != null) clearInterval(statusTimer);
    reconnectTimer = null;
    intentsTimer = null;
    statusTimer = null;
  };

  const setMeta = (key: string, patch: Partial<SessionMeta>) => {
    const cur = get().meta[key] ?? emptyMeta();
    set({ meta: { ...get().meta, [key]: { ...cur, ...patch } } });
  };

  /** 帧入库:map → merge 去重 → 分树 → 元数据(未读/lastTs) */
  const ingest = (data: unknown) => {
    const a = mapActivity(data);
    if (!a) return; // 畸形帧忽略
    const activities = mergeActivities(get().activities, [a]);
    if (activities === get().activities) return; // 重放已收 seq → 去重
    if (a.seq > cursor) cursor = a.seq;
    const key = sessionKeyOf(a);
    const meta = get().meta[key] ?? emptyMeta();
    const isActive = key === get().activeKey;
    // 主 Agent 一轮结束信号(与 Phase 1 chatStore 一致):result 或出错 text
    const turnOver =
      a.worker === "mainagent" && (a.kind === "result" || (a.kind === "text" && a.isError === true));
    const state = get();
    set({
      activities,
      sessions: splitSessions(activities),
      meta: { ...state.meta, [key]: { ...meta, lastTs: a.ts, unread: isActive ? 0 : meta.unread + 1 } },
      chatRunning: turnOver ? false : state.chatRunning,
    });
  };

  const connect = (since: number) => {
    const taskId = get().taskId;
    if (!taskId) return;
    try {
      unsub?.();
      unsub = openSSE(`/api/exploration/activity/stream?task=${encodeURIComponent(taskId)}`, ingest, {
        since,
        onOpen: () => set({ sseLive: true }),
        // 原生 EventSource 自动重连带 Last-Event-ID;store 另以 since=cursor 显式重建兜底
        onError: () => {
          set({ sseLive: false });
          if (reconnectTimer != null) return;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (get().taskId) connect(cursor);
          }, SSE_RECONNECT_MS);
        },
      });
      streamStarted = true;
    } catch {
      // 无 EventSource 环境(测试 jsdom):实时流降级,历史仍可用
    }
  };

  const closeInternal = () => {
    unsub?.();
    unsub = null;
    clearTimers();
    loadingKeys.clear();
    streamStarted = false;
    cursor = 0;
    snapshotCursor = 0;
  };

  return {
    taskId: null,
    activeKey: "main:0",
    mainSegs: [],
    currentSeg: 0,
    meta: {},
    activities: [],
    sessions: emptySplit(),
    intents: [],
    sseLive: false,
    chatRunning: null,
    sending: false,
    stopping: false,
    controllingId: null,
    creatingMain: false,
    error: null,

    open: async (taskId) => {
      closeInternal();
      set({
        taskId,
        activeKey: "main:0",
        mainSegs: [],
        currentSeg: 0,
        meta: {},
        activities: [],
        sessions: emptySplit(),
        intents: [],
        sseLive: false,
        chatRunning: null,
        sending: false,
        stopping: false,
        controllingId: null,
        creatingMain: false,
        error: null,
      });

      // 分段/意图/状态并行拉,失败降级不阻塞历史与流
      const [ms, intents, status] = await Promise.all([
        api<{ sessions?: { seq?: number; created_at?: string }[]; current?: number }>(
          `/api/exploration/main-sessions?task=${taskId}`,
        ).catch(() => null),
        api<unknown>(`/api/exploration/intents?task=${taskId}&limit=300`).catch(() => null),
        api<{ running?: boolean }>(`/api/tasks/${taskId}/chat/status`).catch(() => null),
      ]);
      if (get().taskId !== taskId) return; // 期间已切换任务
      const segs = (Array.isArray(ms?.sessions) ? ms!.sessions : [])
        .map((m) => ({ seq: m.seq ?? 0, createdAt: m.created_at ?? "" }))
        .filter((m) => Number.isFinite(m.seq));
      const currentSeg = ms?.current ?? segs[0]?.seq ?? 0;
      const intentRows = (Array.isArray(intents) ? intents : (intents as { items?: unknown[] })?.items ?? [])
        .map(mapIntent)
        .filter((n): n is IntentNode => n !== null);
      set({
        mainSegs: segs,
        currentSeg,
        activeKey: `main:${currentSeg}`,
        intents: intentRows,
        chatRunning: status?.running === true ? true : status?.running === false ? false : null,
      });

      await get().loadHistory(`main:${currentSeg}`); // 成功后内部连 SSE
      if (get().taskId !== taskId) return;
      intentsTimer = setInterval(() => void get().refreshIntents(), INTENTS_POLL_MS);
      statusTimer = setInterval(() => {
        void api<{ running?: boolean }>(`/api/tasks/${taskId}/chat/status`)
          .then((r) => {
            if (get().taskId === taskId) set({ chatRunning: r.running === true });
          })
          .catch(() => {
            // 轮询尽力而为;send/result/stop 事件也会更新
          });
      }, CHAT_STATUS_POLL_MS);
    },

    close: () => {
      closeInternal();
      set({
        taskId: null,
        activeKey: "main:0",
        mainSegs: [],
        currentSeg: 0,
        meta: {},
        activities: [],
        sessions: emptySplit(),
        intents: [],
        sseLive: false,
        chatRunning: null,
        sending: false,
        stopping: false,
        controllingId: null,
        creatingMain: false,
        error: null,
      });
    },

    select: (key) => {
      const state = get();
      const cur = state.meta[key] ?? emptyMeta();
      set({ activeKey: key, meta: { ...state.meta, [key]: { ...cur, unread: 0 } } });
      if (!cur.loaded && !cur.loading) void get().loadHistory(key);
    },

    loadHistory: async (session, before) => {
      const taskId = get().taskId;
      if (!taskId) return;
      if (session === "system" || session === "unknown") return; // server 无此过滤器,前端也不展示
      const meta = get().meta[session] ?? emptyMeta();
      if (before == null) {
        if (loadingKeys.has(session)) return; // 首页加载去重
        loadingKeys.add(session);
        setMeta(session, { loading: true, error: undefined });
      } else {
        if (meta.loadingMore || !meta.hasMore || !meta.earliestSeq) return;
        setMeta(session, { loadingMore: true });
      }
      const params = new URLSearchParams({
        task: taskId,
        session,
        before: String(before ?? 0),
        limit: String(HISTORY_PAGE),
      });
      try {
        const resp = normalizeHistory(
          await api<unknown>(`/api/exploration/activity/history?${params.toString()}`),
        );
        if (get().taskId !== taskId) return; // 期间已关闭/切换任务,丢弃过期响应
        const items = (resp.items ?? []).map(mapActivity).filter((a): a is Activity => a !== null);
        if (typeof resp.snapshot_cursor === "number" && resp.snapshot_cursor > snapshotCursor) {
          snapshotCursor = resp.snapshot_cursor;
        }
        const activities = mergeActivities(get().activities, items);
        const sessionSeqs = items.filter((a) => sessionKeyOf(a) === session).map((a) => a.seq);
        const oldest = sessionSeqs.length ? Math.min(...sessionSeqs) : meta.earliestSeq;
        const earliestSeq = meta.earliestSeq > 0 ? Math.min(meta.earliestSeq, oldest) : oldest;
        setMeta(session, {
          loaded: true,
          loading: false,
          loadingMore: false,
          hasMore: resp.has_more === true,
          earliestSeq,
          unread: 0,
          error: undefined,
        });
        set({ activities, sessions: splitSessions(activities) });
        // 首页历史落地后补开实时流(boot 失败重试路径也走这里)
        if (!streamStarted) connect(snapshotCursor);
      } catch (e) {
        setMeta(session, {
          loading: false,
          loadingMore: false,
          error: e instanceof ApiError ? e.message : "历史加载失败",
        });
      } finally {
        loadingKeys.delete(session);
      }
    },

    refreshIntents: async () => {
      const taskId = get().taskId;
      if (!taskId) return;
      try {
        const r = await api<unknown>(`/api/exploration/intents?task=${taskId}&limit=300`);
        const rows = (Array.isArray(r) ? r : (r as { items?: unknown[] })?.items ?? [])
          .map(mapIntent)
          .filter((n): n is IntentNode => n !== null);
        if (get().taskId === taskId) set({ intents: rows });
      } catch {
        // 轮询尽力而为;意图控制会本地补丁状态
      }
    },

    newMainSession: async () => {
      const taskId = get().taskId;
      if (!taskId || get().creatingMain) return false;
      set({ creatingMain: true, error: null });
      try {
        const r = await api<{ seq?: number; created_at?: string; current?: number }>(
          `/api/exploration/main-session/new?task=${taskId}`,
          { method: "POST" },
        );
        if (get().taskId !== taskId) return false; // 期间已切换任务:旧任务新分段不得写入新任务分段表(分段表无轮询自愈,终审 I-5)
        const seq = r.seq ?? 0;
        const state = get();
        set({
          creatingMain: false,
          mainSegs: [{ seq, createdAt: r.created_at ?? "" }, ...state.mainSegs.filter((m) => m.seq !== seq)],
          currentSeg: r.current ?? seq,
        });
        get().select(`main:${r.current ?? seq}`);
        return true;
      } catch (e) {
        set({ creatingMain: false, error: e instanceof ApiError ? e.message : "新建会话失败" });
        return false;
      }
    },

    sendMessage: async (text, files) => {
      const state = get();
      const taskId = state.taskId;
      const trimmed = text.trim();
      if (!taskId || state.sending) return false;
      if (!trimmed && !(files && files.length > 0)) return false;
      set({ sending: true, error: null });
      try {
        let attachments: ChatAttachment[] = [];
        if (files && files.length > 0) attachments = await uploadFiles(taskId, files);
        if (get().taskId !== taskId) return false; // 上传挂起期间已切换任务:不把旧任务消息发到新任务域(终审 I-5)
        const res = await api<{ mode?: string }>(`/api/chat?task=${taskId}`, {
          method: "POST",
          body: JSON.stringify({
            message: trimmed,
            attachments: attachments.length > 0 ? attachments : undefined,
            seg: get().currentSeg,
          }),
        });
        if (get().taskId !== taskId) return false; // 期间已切换任务:旧任务响应不把 running 挂到新任务(终审 I-5)
        // mode=rule 是同步完成的一轮(无异步流);llm 模式等待 result/error 复位
        set({ sending: false, chatRunning: res.mode === "rule" ? false : true });
        return true;
      } catch (e) {
        if (get().taskId !== taskId) return false; // 失败也只落在发起任务
        set({ sending: false, error: e instanceof ApiError ? e.message : "发送失败" });
        return false;
      }
    },

    stopChat: async () => {
      const taskId = get().taskId;
      if (!taskId || get().stopping) return;
      set({ stopping: true });
      try {
        await api(`/api/tasks/${taskId}/chat/stop`, { method: "POST" });
        if (get().taskId !== taskId) return; // 期间已切换任务:旧任务 stop 不得复位新任务的 chatRunning(终审 I-5)
        // 服务端 cancel 后即清 chatBusy;流上不再有 result,前端同步复位防输入冻结
        set({ stopping: false, chatRunning: false });
      } catch (e) {
        if (get().taskId !== taskId) return; // 失败也只落在发起任务
        set({ stopping: false, error: e instanceof ApiError ? e.message : "停止失败" });
      }
    },

    controlIntent: async (intentId, action, opts) => {
      const state = get();
      const taskId = state.taskId;
      if (!taskId || state.controllingId) return false;
      const reason = opts?.reason?.trim() ?? "";
      if (action === "cancel" && !reason) {
        set({ error: "请填写删除原因" });
        return false;
      }
      set({ controllingId: intentId, error: null });
      const body: Record<string, unknown> = { action };
      if (action === "cancel") {
        body.reason = reason;
        body.mode = opts?.hard ? "hard" : "soft";
      }
      try {
        const res = await api<{ state?: string; deleted?: { intents?: number } }>(
          `/api/tasks/${taskId}/intents/${intentId}/control`,
          { method: "POST", body: JSON.stringify(body) },
        );
        if (get().taskId !== taskId) return false; // 期间已切换任务:旧任务意图补丁不写新任务列表(终审 I-5)
        // 本地立即补状态(等 5s 轮询太慢);hard 删除按响应从列表移除
        const rows = get().intents;
        const next =
          action === "cancel" && opts?.hard === true
            ? rows.filter((n) => n.id !== intentId)
            : rows.map((n) =>
                n.id === intentId
                  ? { ...n, state: res.state || (action === "pause" ? "paused" : action === "resume" ? "open" : "deleted") }
                  : n,
              );
        set({ controllingId: null, intents: next });
        return true;
      } catch (e) {
        if (get().taskId !== taskId) return false; // 失败也只落在发起任务
        set({ controllingId: null, error: e instanceof ApiError ? e.message : "操作失败" });
        return false;
      }
    },
  };
});
