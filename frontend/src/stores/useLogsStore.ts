// stores/useLogsStore.ts — 服务日志实时 tail 域(SSE 订阅 + 环形缓冲 + 暂停恢复 + 历史翻页 + 过滤)。
// server 契约(逐一 grep 核实:server/server.go:817-819 路由 + server/logsink.go + server/server.go):
// - SSE GET /api/logs/stream?since=<seq>:连接即重放 ring 中 seq>since 的行(上限 1000),
//   之后逐行推送。message 帧 = LogLine JSON {seq, db_id?, ts, level, tag, text}。
//   注意:streamLogs 只发 data: 行、不发 id: 行 → EventSource 原生 Last-Event-ID 在此端点
//   是空操作;store 自己从 JSON.seq 记游标,断线显式以 since=<lastSeq> 重建,重放靠 seq 去重。
// - GET /api/logs?since=<seq>&limit=500 → {items, cursor}(恢复时按暂停前最后可见 seq 续拉缺口)
// - GET /api/logs/history?before=<db_id>&limit=200 → {items, has_more}
//   (items 按时间倒序、seq 为 0;前端赋合成负 seq 保持排序/去重,按 db_id 去重)
// 钉子(controller Review Focus #1):环形缓冲 3000 行超限截头部;暂停时 UI 冻结但缓冲继续;
// 恢复后按暂停时最后可见 seq 续拉。UI 冻结模型:lines 永远收满直播帧;visibleLines 是
// pause() 时刻的快照,页面渲染 paused ? visibleLines : lines。
import { create } from "zustand";
import { api } from "../lib/api";
import { openSSE } from "../lib/sse";

/** 环形缓冲上限(与 server logSink cap 一致) */
export const LOG_RING_MAX = 3000;
/** 断线显式重建延时(原生自动重连之外的续传兜底) */
export const SSE_RECONNECT_MS = 1000;
/** 历史页大小(server 上限 500) */
export const HISTORY_PAGE = 200;
/**
 * 续拉页大小:server getLogs 把 limit 钳到 ring cap(3000),而 recent() 超限保留的是
 * 「最新」N 行 —— 页取满 3000 = 一次拿全 ring 里 seq>since 的所有行(缺口必在 ring 内),
 * 后续轮次只是防御(server 端不可能还有更早数据)。
 */
export const RESUME_PAGE = 3000;
/** 续拉轮次上限(防死循环;正常一轮即够,余量防御) */
export const RESUME_MAX_ROUNDS = 3;

export type LogLevel = "info" | "warn" | "error";
export type LevelFilter = "all" | LogLevel;

/** LogLine(server snake_case JSON 直透,前端不再转 camelCase —— 字段短、全透传展示)。 */
export interface LogLine {
  seq: number;
  db_id?: number;
  ts: string;
  level: string;
  tag: string;
  text: string;
}

/** 追加一帧:seq 去重(>0 才参与)、尾部追加、超限截头部。纯函数,测试直调。 */
export function appendLine(buf: LogLine[], line: LogLine): LogLine[] {
  if (line.seq > 0 && buf.some((l) => l.seq === line.seq)) return buf;
  const next = [...buf, line];
  return next.length > LOG_RING_MAX ? next.slice(next.length - LOG_RING_MAX) : next;
}

/** 过滤:q 匹配 text/tag(大小写不敏感),level !== "all" 时按级别过滤。 */
export function filterLines(lines: LogLine[], q: string, level: LevelFilter): LogLine[] {
  const needle = q.trim().toLowerCase();
  return lines.filter(
    (l) =>
      (level === "all" || l.level === level) &&
      (!needle || l.text.toLowerCase().includes(needle) || l.tag.toLowerCase().includes(needle)),
  );
}

/** 计数:总数 / warn / error(工具条徽标)。 */
export function logCounts(lines: LogLine[]): { total: number; warn: number; error: number } {
  let warn = 0;
  let error = 0;
  for (const l of lines) {
    if (l.level === "warn") warn++;
    else if (l.level === "error") error++;
  }
  return { total: lines.length, warn, error };
}

interface LogsState {
  /** 环形缓冲(时间升序,≤3000);暂停时也继续收帧 */
  lines: LogLine[];
  /** pause() 时刻的快照;仅暂停时有意义(页面渲染 paused ? visibleLines : lines) */
  visibleLines: LogLine[];
  paused: boolean;
  live: boolean;
  loadingHistory: boolean;
  /** 是否可能有更早的历史(DB 翻页);初始 true 让「加载更早」入口可达,首拉回 has_more=false 后熄灭 */
  hasMore: boolean;
  q: string;
  level: LevelFilter;
  error: string | null;
  /** 打开实时流(幂等:先关旧连接);since=当前 lastSeq */
  open: () => void;
  /** 关闭流并清状态(重连定时器一并取消) */
  close: () => void;
  /** 暂停:冻结 UI 快照;缓冲继续收帧 */
  pause: () => void;
  /** 恢复:解冻 + 按暂停时最后可见 seq 经 GET /api/logs 续拉缺口 */
  resume: () => Promise<void>;
  /** 清屏:缓冲与快照清空;连接与游标保留 */
  clear: () => void;
  /** 向上翻更早日志(before=当前最小 db_id;缺省=取最近一页) */
  loadHistory: (before?: number, limit?: number) => Promise<void>;
  setQ: (q: string) => void;
  setLevel: (level: LevelFilter) => void;
}

let unsub: (() => void) | null = null;
let lastSeq = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function parseFrame(data: unknown): LogLine | null {
  if (data == null || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const seq = typeof r.seq === "number" ? r.seq : 0;
  if (seq <= 0) return null;
  return {
    seq,
    db_id: typeof r.db_id === "number" ? r.db_id : undefined,
    ts: typeof r.ts === "string" ? r.ts : "",
    level: typeof r.level === "string" ? r.level : "info",
    tag: typeof r.tag === "string" ? r.tag : "",
    text: typeof r.text === "string" ? r.text : "",
  };
}

/** 从缓冲行提取最小 db_id(历史翻页游标;0 = 没有可回溯的 db_id)。 */
function minDbId(lines: LogLine[]): number {
  let min = 0;
  for (const l of lines) {
    if (l.db_id && (min === 0 || l.db_id < min)) min = l.db_id;
  }
  return min;
}

export const useLogsStore = create<LogsState>()((set, get) => {
  const clearReconnect = () => {
    if (reconnectTimer != null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const connect = (since: number) => {
    try {
      unsub?.();
      unsub = openSSE("/api/logs/stream", (data) => {
        const line = parseFrame(data);
        if (!line) return; // 畸形帧忽略
        if (line.seq > lastSeq) lastSeq = line.seq;
        set({ lines: appendLine(get().lines, line) });
      }, {
        since,
        onOpen: () => set({ live: true, error: null }),
        // 原生 EventSource 自动重连不带新 since(服务端此端点也不发 id: 行),
        // store 以 since=<lastSeq> 显式重建兜底,重放帧被 seq 去重
        onError: () => {
          set({ live: false });
          if (reconnectTimer != null) return;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect(lastSeq);
          }, SSE_RECONNECT_MS);
        },
      });
    } catch {
      // 无 EventSource 环境(测试 node):实时流降级,历史/续拉仍可用
    }
  };

  return {
    lines: [],
    visibleLines: [],
    paused: false,
    live: false,
    loadingHistory: false,
    hasMore: true,
    q: "",
    level: "all",
    error: null,

    open: () => {
      unsub?.();
      clearReconnect();
      unsub = null;
      connect(lastSeq); // 首次 open 时 lastSeq=0 → since=0
    },

    close: () => {
      unsub?.();
      unsub = null;
      clearReconnect();
      lastSeq = 0;
      set({ lines: [], visibleLines: [], paused: false, live: false, loadingHistory: false, hasMore: true, error: null });
    },

    pause: () => {
      if (get().paused) return;
      set({ paused: true, visibleLines: get().lines });
    },

    resume: async () => {
      if (!get().paused) return;
      const frozen = get().visibleLines;
      const frozenSeq = frozen.length > 0 ? frozen[frozen.length - 1].seq : 0;
      set({ paused: false, visibleLines: get().lines });
      // 按暂停时最后可见 seq 续拉:直播帧一般已在缓冲(重叠帧去重为空操作);
      // SSE 停摆/丢帧时这里把缺段补齐
      if (frozenSeq > 0) {
        // 循环续拉:server recent() 超限保留「最新」一页 —— 单次小页会把缺口前段静默丢掉。
        // 页大小取 ring cap(3000,server getLogs 把 limit 钳到 cap,一页即全量 ring),
        // 再按 items 最小 seq 向前走;短页 = 已到最早,无前进 = 防死循环。
        // 各轮先收齐再一次排序合并:多轮页是倒序窗口,边收边 append 会乱序。
        let since = frozenSeq;
        let prevMinSeq = Number.POSITIVE_INFINITY;
        const pending: LogLine[] = [];
        for (let round = 0; round < RESUME_MAX_ROUNDS; round++) {
          let items: unknown[];
          try {
            const r = await api<{ items?: unknown[]; cursor?: number }>(`/api/logs?since=${since}&limit=${RESUME_PAGE}`);
            items = r.items ?? [];
          } catch (e) {
            set({ error: e instanceof Error ? e.message : "续拉失败" });
            break;
          }
          if (items.length === 0) break;
          let minSeq = Number.POSITIVE_INFINITY;
          for (const raw of items) {
            const line = parseFrame(raw);
            if (!line) continue;
            if (line.seq < minSeq) minSeq = line.seq;
            if (line.seq > lastSeq) lastSeq = line.seq;
            pending.push(line);
          }
          if (items.length < RESUME_PAGE) break; // 短页:缺口已补齐到最早
          if (!Number.isFinite(minSeq) || minSeq >= prevMinSeq) break; // 无更早页可拿:防死循环
          prevMinSeq = minSeq;
          since = minSeq - 1;
        }
        if (pending.length > 0) {
          pending.sort((a, b) => a.seq - b.seq);
          let lines = get().lines;
          for (const line of pending) lines = appendLine(lines, line);
          // 续拉期间用户可能又点了暂停:缓冲照常落库,只有未暂停时才同步解冻快照
          if (get().paused) set({ lines });
          else set({ lines, visibleLines: lines });
        }
      }
    },

    // 清屏只清视图缓冲;DB 历史仍可回溯(hasMore 保持现状)
    clear: () => set({ lines: [], visibleLines: [] }),

    loadHistory: async (before?: number, limit = HISTORY_PAGE) => {
      if (get().loadingHistory) return;
      set({ loadingHistory: true });
      const cursor = before ?? minDbId(get().lines);
      try {
        const q = new URLSearchParams({ limit: String(limit) });
        if (cursor > 0) q.set("before", String(cursor));
        const r = await api<{ items?: Record<string, unknown>[]; has_more?: boolean }>(`/api/logs/history?${q}`);
        const items = r.items ?? [];
        if (items.length > 0) {
          // items 服务端按时间倒序(最新在前);赋合成 seq(低于现有最小 seq)保持升序展示
          const lines = get().lines;
          const minSeq = lines.reduce((m, l) => Math.min(m, l.seq), 0);
          const seen = new Set(lines.filter((l) => l.db_id).map((l) => l.db_id as number));
          const older: LogLine[] = [];
          for (let i = items.length - 1; i >= 0; i--) {
            const raw = items[i];
            const dbId = typeof raw.db_id === "number" ? raw.db_id : 0;
            if (dbId > 0) {
              if (seen.has(dbId)) continue;
              seen.add(dbId);
            }
            older.push({
              seq: minSeq - items.length + i,
              db_id: dbId > 0 ? dbId : undefined,
              ts: typeof raw.ts === "string" ? raw.ts : "",
              level: typeof raw.level === "string" ? raw.level : "info",
              tag: typeof raw.tag === "string" ? raw.tag : "",
              text: typeof raw.text === "string" ? raw.text : "",
            });
          }
          set({ lines: [...older, ...lines].slice(-LOG_RING_MAX) });
        }
        set({ hasMore: !!r.has_more });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : "历史加载失败" });
      } finally {
        set({ loadingHistory: false });
      }
    },

    setQ: (q) => set({ q }),
    setLevel: (level) => set({ level }),
  };
});
