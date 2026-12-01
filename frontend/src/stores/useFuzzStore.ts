// stores/useFuzzStore.ts — HTTP 爆破(Burp Intruder 类)store。
// server 契约(server/fuzzer.go):
// - POST /api/fuzzer/attacks {template_raw,mode,concurrency,record_traffic,payloads} → {attack_id,total}
// - POST /api/fuzzer/attacks/{id}/stop → {ok:true}
// - SSE /api/fuzzer/attacks/{id}/stream:事件 snapshot(全量)/result(增量数组)/done
// 字典在边车代理后:前端 getDictionary(id) 把 entries[].path 解析成 payload 数组,
// 后端只收具体 payloads(server 无法直接读边车存储)。
import { create } from "zustand";
import { api } from "../lib/api";
import { openSSE } from "../lib/sse";
import { getDictionary } from "../lib/dictionaryTypes";

export interface FuzzResultDto {
  index: number;
  combo: Record<string, string>;
  status: number;
  resp_len: number;
  elapsed_ms: number;
  error?: string;
  body: string;
}

export type FuzzPayloadSource =
  | { kind: "dict"; dictId: string }
  | { kind: "raw"; text: string };

export interface FuzzFilters {
  status: string;
  minLen: string;
  maxLen: string;
  contains: string;
}

const FUZZ_POSITION_RE = /\{\{\s*([A-Za-z0-9_-]{1,64})\s*\}\}/g;

/** 提取模板中的占位符名(按出现序去重)。 */
export function parseFuzzPositions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(FUZZ_POSITION_RE)) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

/** 预计组合总数(与 server CountFuzzCombos 同义)。 */
export function estimateFuzzTotal(
  mode: string,
  positions: string[],
  sets: Record<string, string[]>,
): number {
  const lens = positions.map((p) => sets[p]?.length ?? 0);
  switch (mode) {
    case "sniper":
      return lens.reduce((a, b) => a + b, 0);
    case "battering_ram":
      return lens.length > 0 ? lens[0] : 0;
    case "pitchfork":
      return lens.length > 0 ? Math.min(...lens) : 0;
    case "cluster_bomb": {
      if (lens.length === 0) return 0;
      let total = 1;
      for (const n of lens) {
        if (n === 0) return 0;
        total *= n;
      }
      return total;
    }
    default:
      return 0;
  }
}

/** 结果过滤:状态码(前缀匹配)/长度区间/payload 子串。 */
export function filterFuzzResults(
  results: FuzzResultDto[],
  f: FuzzFilters,
): FuzzResultDto[] {
  return results.filter((r) => {
    if (f.status.trim() && !String(r.status).startsWith(f.status.trim())) return false;
    const min = Number(f.minLen);
    if (f.minLen.trim() !== "" && Number.isFinite(min) && r.resp_len < min) return false;
    const max = Number(f.maxLen);
    if (f.maxLen.trim() !== "" && Number.isFinite(max) && r.resp_len > max) return false;
    if (f.contains.trim()) {
      const needle = f.contains.trim().toLowerCase();
      const hay = Object.values(r.combo ?? {}).join(" ").toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

interface FuzzStoreState {
  templateText: string;
  mode: string;
  concurrency: number;
  recordTraffic: boolean;
  payloadSources: Record<string, FuzzPayloadSource>;
  resolvedPayloads: Record<string, string[]>;
  attackId: string | null;
  total: number;
  results: FuzzResultDto[];
  done: boolean;
  dropped: number;
  sseConnected: boolean;
  error: string | null;
  filters: FuzzFilters;
  setTemplate: (text: string) => void;
  /** 重放器「发送到 Fuzzer」入口 */
  importTemplate: (raw: string) => void;
  setMode: (mode: string) => void;
  setConcurrency: (n: number) => void;
  toggleRecordTraffic: () => void;
  setPayloadSource: (pos: string, src: FuzzPayloadSource) => void;
  setRawPayloads: (pos: string, text: string) => void;
  loadDictEntries: (pos: string, dictId: string) => Promise<void>;
  setFilters: (patch: Partial<FuzzFilters>) => void;
  /** 解析 payload 源 → payloads 数组(raw 立即生效;dict 需先 loadDictEntries) */
  resolvePayloads: () => Record<string, string[]>;
  start: () => Promise<boolean>;
  stop: () => Promise<void>;
  acquire: () => void;
  release: () => void;
  reset: () => void;
}

let sseRefs = 0;
let sseClose: (() => void) | null = null;

function parseRawList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export const useFuzzStore = create<FuzzStoreState>()((set, get) => ({
  templateText: "",
  mode: "sniper",
  concurrency: 5,
  recordTraffic: false,
  payloadSources: {},
  resolvedPayloads: {},
  attackId: null,
  total: 0,
  results: [],
  done: false,
  dropped: 0,
  sseConnected: false,
  error: null,
  filters: { status: "", minLen: "", maxLen: "", contains: "" },

  setTemplate: (text) => set({ templateText: text }),
  importTemplate: (raw) => set({ templateText: raw, attackId: null, total: 0, results: [], done: false }),
  setMode: (mode) => set({ mode }),
  setConcurrency: (n) => set({ concurrency: n }),
  toggleRecordTraffic: () => set({ recordTraffic: !get().recordTraffic }),
  setPayloadSource: (pos, src) =>
    set({ payloadSources: { ...get().payloadSources, [pos]: src } }),
  setRawPayloads: (pos, text) => {
    set({
      payloadSources: { ...get().payloadSources, [pos]: { kind: "raw", text } },
      resolvedPayloads: { ...get().resolvedPayloads, [pos]: parseRawList(text) },
    });
  },
  loadDictEntries: async (pos, dictId) => {
    set({ payloadSources: { ...get().payloadSources, [pos]: { kind: "dict", dictId } } });
    try {
      const dict = await getDictionary(dictId);
      set({
        resolvedPayloads: {
          ...get().resolvedPayloads,
          [pos]: dict.entries.map((e) => e.path),
        },
        error: null,
      });
    } catch (err) {
      set({ error: `字典 ${dictId} 加载失败:${err instanceof Error ? err.message : "字典服务不可用"}` });
    }
  },
  setFilters: (patch) => set({ filters: { ...get().filters, ...patch } }),

  resolvePayloads: () => {
    const positions = parseFuzzPositions(get().templateText);
    const sources = get().payloadSources;
    const resolved = get().resolvedPayloads;
    const out: Record<string, string[]> = {};
    for (const p of positions) {
      const src = sources[p];
      if (src?.kind === "raw") {
        const list = parseRawList(src.text);
        if (list.length > 0) out[p] = list;
      } else if (src?.kind === "dict") {
        const list = resolved[p];
        if (list && list.length > 0) out[p] = list;
      }
    }
    return out;
  },

  start: async () => {
    const templateText = get().templateText;
    const payloads = get().resolvePayloads();
    const missing = parseFuzzPositions(templateText).filter((p) => !payloads[p]);
    if (missing.length > 0) {
      set({ error: `位置 ${missing.join(", ")} 还没有 payload` });
      return false;
    }
    try {
      const out = await api<{ attack_id: string; total: number }>("/api/fuzzer/attacks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          template_raw: templateText,
          mode: get().mode,
          concurrency: get().concurrency,
          record_traffic: get().recordTraffic,
          payloads,
        }),
      });
      set({ attackId: out.attack_id, total: out.total, results: [], done: false, dropped: 0, error: null });
      // 攻击已启动,建立 SSE(经 acquire refcount;页面刷新后重新 GET 详情)
      sseRefs = 0;
      if (sseClose) {
        sseClose();
        sseClose = null;
      }
      get().acquire();
      return true;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "启动攻击失败" });
      return false;
    }
  },

  stop: async () => {
    const id = get().attackId;
    if (!id) return;
    try {
      await api(`/api/fuzzer/attacks/${encodeURIComponent(id)}/stop`, { method: "POST" });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "停止失败" });
    }
  },

  acquire: () => {
    const id = get().attackId;
    if (!id || sseClose) {
      if (sseClose) sseRefs += 1;
      return;
    }
    sseRefs += 1;
    // 重连语义(计划约定):先重新 GET 全量恢复 results/done/dropped,
    // 再订阅 SSE 增量;详情拉取失败由 SSE snapshot 兜底。
    void api<{ results?: FuzzResultDto[]; done?: boolean; dropped?: number }>(
      `/api/fuzzer/attacks/${encodeURIComponent(id)}`,
    )
      .then((d) => {
        if (get().attackId === id) {
          set({ results: d.results ?? [], done: !!d.done, dropped: d.dropped ?? 0 });
        }
      })
      .catch(() => {});
    sseClose = openSSE(
      `/api/fuzzer/attacks/${encodeURIComponent(id)}/stream`,
      (data, event) => {
        if (event === "snapshot") set({ results: (data as FuzzResultDto[]) ?? [] });
        else if (event === "result")
          set({ results: [...get().results, ...((data as FuzzResultDto[]) ?? [])] });
        else if (event === "done") set({ done: true });
      },
      {
        events: ["snapshot", "result", "done"],
        onOpen: () => set({ sseConnected: true }),
        onError: () => set({ sseConnected: false }),
      },
    );
  },

  release: () => {
    if (!sseClose) return;
    sseRefs = Math.max(0, sseRefs - 1);
    if (sseRefs === 0) {
      sseClose();
      sseClose = null;
      set({ sseConnected: false });
    }
  },

  reset: () => {
    if (sseClose) {
      sseClose();
      sseClose = null;
    }
    sseRefs = 0;
    set({
      templateText: "",
      mode: "sniper",
      concurrency: 5,
      recordTraffic: false,
      payloadSources: {},
      resolvedPayloads: {},
      attackId: null,
      total: 0,
      results: [],
      done: false,
      dropped: 0,
      sseConnected: false,
      error: null,
      filters: { status: "", minLen: "", maxLen: "", contains: "" },
    });
  },
}));
