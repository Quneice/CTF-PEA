// useInflightStore — LLM 实时在途调用(GET /api/llm/inflight)的引用计数轮询。
// 数据源:llmrec 在途注册表(调用开始登记/首个 chunk 转 streaming/结束注销)。
// 消费者(chat 页 running 行、LLM 记录页面板)各自 acquire(tag),集合非空才轮询
// (1s),归零停链并清快照——与 useChatStore 的 cursor 轮询同款非响应式句柄写法。
import { create } from "zustand";
import { api } from "../lib/api";

/** server inflight DTO(snake_case)→ 桌面 camelCase。 */
export interface InflightCall {
  sessionId: string;
  worker: string;
  taskId: string;
  profile: string;
  model: string;
  state: "connecting" | "streaming";
  startedAt: string;
}

export const INFLIGHT_POLL_MS = 1000;

interface InflightState {
  /** 当前在途调用快照(最近一跳;无轮询时为空) */
  calls: InflightCall[];
  /** 登记一个消费者(同标签幂等);集合从空变非空时启动轮询链 */
  acquire: (tag: string) => void;
  /** 注销消费者;集合归零停轮询并清快照 */
  release: (tag: string) => void;
}

interface InflightResp {
  calls?: unknown[];
}

export function mapInflight(raw: unknown): InflightCall | null {
  if (raw == null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const state = r.state === "streaming" ? "streaming" : "connecting";
  return {
    sessionId: str(r.session_id),
    worker: str(r.worker),
    taskId: str(r.task_id),
    profile: str(r.profile),
    model: str(r.model),
    state,
    startedAt: str(r.started_at),
  };
}

export const useInflightStore = create<InflightState>()((set) => {
  // —— 非响应式句柄:消费者集合与轮询链归 store,组件只读切片 ——
  const consumers = new Set<string>();
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  let tickInFlight = false; // tick 在途(链活着但还没排下一个定时器的窗口)

  const stopPoll = () => {
    if (pollTimer != null) clearTimeout(pollTimer);
    pollTimer = null;
    polling = false;
    set({ calls: [] });
  };

  const tick = async () => {
    tickInFlight = true;
    try {
      if (consumers.size === 0) {
        stopPoll();
        return;
      }
      try {
        const r = await api<InflightResp>("/api/llm/inflight");
        const calls = (Array.isArray(r.calls) ? r.calls : [])
          .map(mapInflight)
          .filter((c): c is InflightCall => c !== null);
        set({ calls });
      } catch {
        /* 瞬时失败继续轮询(与 chat store 同语义) */
      }
      if (consumers.size > 0) {
        pollTimer = setTimeout(() => void tick(), INFLIGHT_POLL_MS);
      } else {
        stopPoll();
      }
    } finally {
      tickInFlight = false;
    }
  };

  const startPoll = () => {
    // 链存活的完整判据:polling 且(已排定时器 或 tick 在途)。二者皆无而 polling
    // 仍为 true = 死区(消费者泄漏后计时器环境切换等)→ 重置重启。
    if (polling && (pollTimer != null || tickInFlight)) return;
    polling = false;
    if (consumers.size === 0) return;
    polling = true;
    void tick();
  };

  return {
    calls: [],

    acquire: (tag) => {
      consumers.add(tag);
      startPoll(); // 幂等:健康链直接返回;死区则借此复活
    },

    release: (tag) => {
      consumers.delete(tag);
      if (consumers.size === 0) stopPoll();
    },
  };
});
