// stores/useChatStore.ts — 主 Agent 编排会话(任务 chat)。
// 契约(server/server.go):
// - 历史+增量:GET /api/exploration/activity?task=<id>&since=<cursor> → {items:ActivityDTO[],cursor}
// - 实时流:  GET /api/exploration/activity/stream?task=<id>(SSE,id 行 = seq,断线 EventSource
//             自动以 Last-Event-ID 重连,后端补播缺口 → 中断不丢消息)
// - 发送:    POST /api/chat?task=<id> {message} → 202(llm)|200(rule);人turn 由服务端
//             持久化+广播(worker=mainagent kind=user),前端不做本地回显
// - 状态:    GET /api/tasks/{id}/chat/status → {running};停止: POST /api/tasks/{id}/chat/stop
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { openSSE } from "../lib/sse";

export interface ChatMessage {
  seq: number;
  role: "user" | "assistant";
  kind: string;
  tool: string;
  summary: string;
  detail: string;
  isError: boolean;
  ts: string;
}

interface ActivityEvent {
  seq?: number;
  worker?: string;
  kind?: string;
  tool?: string;
  summary?: string;
  detail?: string;
  is_error?: boolean;
  ts?: string;
}

/** SSE/HTTP 活动事件 → 消息;仅主 Agent 会话(worker=mainagent),其余丢弃。 */
export function activityToMessage(data: unknown): ChatMessage | null {
  if (data == null || typeof data !== "object") return null;
  const a = data as ActivityEvent;
  if (a.worker !== "mainagent" || typeof a.seq !== "number" || typeof a.kind !== "string") return null;
  return {
    seq: a.seq,
    role: a.kind === "user" ? "user" : "assistant",
    kind: a.kind,
    tool: typeof a.tool === "string" ? a.tool : "",
    summary: typeof a.summary === "string" ? a.summary : "",
    detail: typeof a.detail === "string" ? a.detail : "",
    isError: a.is_error === true,
    ts: typeof a.ts === "string" ? a.ts : "",
  };
}

interface ChatState {
  taskId: string | null;
  messages: ChatMessage[];
  running: boolean;
  error: string | null;
  /** 进入任务会话:拉历史 + 订阅实时流(重复调用先关旧流)。 */
  open: (taskId: string) => Promise<void>;
  send: (text: string) => Promise<boolean>;
  stop: () => Promise<void>;
  /** 关闭订阅;保留消息以便切回任务不闪烁。 */
  close: () => void;
}

export const useChatStore = create<ChatState>()((set, get) => {
  let unsub: (() => void) | null = null;

  const ingest = (data: unknown) => {
    const m = activityToMessage(data);
    if (!m) return;
    const state = get();
    if (state.messages.some((x) => x.seq >= m.seq)) return; // 重连补播重叠 → 按 seq 去重
    // 一轮结束的信号:result(正常完成)或 is_error 的 text(主 Agent 出错,
    // 上游不发 result)。二者都把 running 复位,否则输入永久冻结。
    const turnOver = m.kind === "result" || (m.isError && m.kind === "text");
    set({
      messages: [...state.messages, m],
      running: turnOver ? false : state.running,
    });
  };

  return {
    taskId: null,
    messages: [],
    running: false,
    error: null,

    open: async (taskId) => {
      unsub?.();
      set({ taskId, error: null });
      try {
        const st = await api<{ running: boolean }>(`/api/tasks/${taskId}/chat/status`);
        set({ running: st.running });
      } catch {
        // 状态查询失败不阻塞历史/流
      }
      try {
        const hist = await api<{ items: unknown[]; cursor: number }>(`/api/exploration/activity?task=${taskId}`);
        const msgs = hist.items
          .map(activityToMessage)
          .filter((m): m is ChatMessage => m !== null)
          .sort((a, b) => a.seq - b.seq);
        set({ messages: msgs });
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "历史加载失败" });
      }
      unsub = openSSE(`/api/exploration/activity/stream?task=${taskId}`, ingest);
    },

    send: async (text) => {
      const { taskId, running } = get();
      if (!taskId || running) return false;
      set({ error: null });
      try {
        const res = await api<{ mode?: string }>(`/api/chat?task=${taskId}`, {
          method: "POST",
          body: JSON.stringify({ message: text }),
        });
        // mode=rule(未配 LLM)是同步完成的一轮:服务端只发 text 事件、永不发
        // result——置 running 会永久冻结输入。202/llm 模式才有异步流要等。
        if (res.mode === "rule") {
          set({ running: false });
        } else {
          set({ running: true });
        }
        return true;
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "发送失败" });
        return false;
      }
    },

    stop: async () => {
      const { taskId } = get();
      if (!taskId) return;
      try {
        await api(`/api/tasks/${taskId}/chat/stop`, { method: "POST" });
        // 服务端在 cancel 后即清 chatBusy;流上不会再有 result 事件,
        // 前端同步复位,避免输入冻结(新一轮 send 由 409 守护兜底)。
        set({ running: false });
      } catch (e) {
        set({ error: e instanceof ApiError ? e.message : "停止失败" });
      }
    },

    close: () => {
      unsub?.();
      unsub = null;
    },
  };
});
