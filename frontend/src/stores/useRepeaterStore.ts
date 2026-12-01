// stores/useRepeaterStore.ts — Repeater 请求重发工作台 store(zustand + localStorage 手动持久化)。
// server 契约(server/repeater.go):
// - POST /api/repeater/send body {method, http_version?, url, headers:{k:v}, body, timeout_ms?,
//   insecure_skip_verify?, use_recording_proxy?}
//   → {status, status_text, proto, headers:{k:[v]}, body, body_truncated, body_bytes, elapsed_ms, url, error?}
// 编辑器语义移植 up:web/src/components/repeater/repeater-http.ts + repeater-store.ts(6997a46):
// 请求编辑器为原文 textarea(首行 METHOD path HTTP/x.y + 头 + 空行 + 正文),send 时
// parseRawRequest 拆成结构化 JSON(body 原文透传不改写);seedFromEvidence 从流量原文
// 构建草稿(缺 Host 头按 exchange.url 补齐);历史封顶 20;持久化体积封顶 256k 字符/响应。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { TrafficExchange } from "../lib/types";
import { useFuzzStore } from "./useFuzzStore";

export const REPEATER_STORAGE_KEY = "ctf-pentest:repeater:v1";
/** 历史封顶(上游 MAX_HISTORY)。 */
export const REPEATER_MAX_HISTORY = 20;
/** 持久化时单条响应正文截断阈值(上游 MAX_RESPONSE_CHARS)。 */
export const REPEATER_MAX_RESPONSE_CHARS = 256 * 1024;

/** server repeaterSendResponse 的 camelCase 形态。 */
export interface RepeaterSendResult {
  status: number;
  statusText: string;
  proto: string;
  headers: Record<string, string[]>;
  body: string;
  bodyTruncated: boolean;
  bodyBytes: number;
  elapsedMs: number;
  url: string;
  /** 传输层失败时 server 回填的错误文案(HTTP 状态仍为 200) */
  error?: string;
}

export interface RepeaterHistoryEntry {
  id: string;
  at: string;
  method: string;
  url: string;
  requestText: string;
  response: RepeaterSendResult;
}

/** parseRawRequest 的解析结果(编辑器草稿的结构化镜像)。 */
export interface RepeaterParsed {
  method: string;
  url: string;
  headersText: string;
  body: string;
  httpVersion: string;
}

// ---- 报文解析纯函数(语义移植上游 repeater-http.ts) ----

/** 逐行拆 "Name: value";同名头合并(Cookie 分号、其余逗号),非法行跳过。 */
export function parseHeadersText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const name = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!name) continue;
    const existing = Object.keys(result).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!existing) result[name] = value;
    else {
      const sep = existing.toLowerCase() === "cookie" ? "; " : ", ";
      result[existing] = `${result[existing]}${sep}${value}`;
    }
  }
  return result;
}

/** 头部对象拼回文本(响应 headers 是 k:[v] 形态,多值逐行展开)。 */
export function formatHeaders(headers: Record<string, string[]> | Record<string, string>): string {
  return Object.entries(headers)
    .flatMap(([name, value]) => (Array.isArray(value) ? value.map((v) => `${name}: ${v}`) : [`${name}: ${value}`]))
    .join("\n");
}

/** 仅按 HTTP 分隔(空行)切开;正文按文本原样保留。 */
export function splitRequestText(text: string): { headersText: string; body: string } {
  const separator = /\r?\n\r?\n/.exec(text);
  if (!separator) return { headersText: text, body: "" };
  return { headersText: text.slice(0, separator.index), body: text.slice(separator.index + separator[0].length) };
}

export function joinRequestText(headersText: string, body: string): string {
  if (!headersText && !body) return "";
  return `${headersText.replace(/(?:\r?\n)+$/, "")}\n\n${body}`;
}

export function getHostHeader(headersText: string): string {
  const headers = parseHeadersText(headersText);
  const name = Object.keys(headers).find((k) => k.toLowerCase() === "host");
  return name ? headers[name] : "";
}

/** 在头部文本里插入/替换首个 Host 头(旧抓包可能缺 Host,补齐才能构造绝对 URL)。 */
export function setHostHeader(headersText: string, host: string): string {
  const lines = headersText.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((line) => /^\s*host\s*:/i.test(line));
  const value = host.replace(/[\r\n]/g, "").trim();
  const result = lines.flatMap((line, index) => {
    if (!/^\s*host\s*:/i.test(line)) return [line];
    return index === first && value ? [`Host: ${value}`] : [];
  });
  if (first < 0 && value) result.unshift(`Host: ${value}`);
  return result.join("\n");
}

/** url 的 http/https origin;非法/非 http(s) 返回空串。 */
export function connectionOrigin(url: string): string {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : "";
  } catch {
    return "";
  }
}

/**
 * 原文请求解析:首行 `METHOD path HTTP/x.y`;相对路径按 targetOrigin(否则按
 * Host 头补 https://)拼绝对 URL。解析失败抛中文错误(send 按钮据此提示)。
 */
export function parseRawRequest(text: string, targetOrigin = ""): RepeaterParsed {
  const newline = text.indexOf("\n");
  const line = (newline < 0 ? text : text.slice(0, newline)).trim();
  const match = /^([A-Za-z]+)\s+(\S+)\s+(HTTP\/(?:1\.[01]|2(?:\.0)?))$/.exec(line);
  if (!match) throw new Error("请求首行应为:POST /path HTTP/1.1");
  const parts = splitRequestText(newline < 0 ? "" : text.slice(newline + 1));
  let url: URL;
  if (/^https?:\/\//i.test(match[2])) {
    url = new URL(match[2]);
  } else {
    if (!match[2].startsWith("/")) throw new Error("请求路径必须以 / 开头,或填写完整 http/https URL");
    const origin = connectionOrigin(targetOrigin) || connectionOrigin(`https://${getHostHeader(parts.headersText)}`);
    if (!origin) throw new Error("请填写 Host 请求头或设置发送目标");
    url = new URL(origin + match[2]);
  }
  if (url.hash) throw new Error("请求路径不能包含 URL 片段,请使用 %23 表示 #");
  return {
    ...parts,
    method: match[1].toUpperCase(),
    url: url.href,
    httpVersion: match[3] === "HTTP/2" ? "HTTP/2.0" : match[3],
  };
}

/** server 响应拼回原文(状态行 + 头 + 空行 + 正文),供响应查看器展示。 */
export function buildRawResponse(response: RepeaterSendResult): string {
  if (!response.status) return response.error ? `发送失败:${response.error}` : "";
  const statusLine = `${response.proto || "HTTP/1.1"} ${response.statusText || response.status}`.trim();
  return `${statusLine}\n${formatHeaders(response.headers)}\n\n${response.body}`;
}

/**
 * 流量原文 → 工作台草稿(上游 requestFromTraffic 语义):
 * 首行非法/报文不完整抛错;缺 Host 头按 exchange.url(退回 exchange.host)补齐。
 */
export function requestFromTraffic(
  raw: string,
  exchange: { method: string; url: string; host: string },
): { requestText: string; targetOrigin: string } {
  const firstLine = /^[^\r\n]+(?:\r?\n|$)/.exec(raw);
  if (!firstLine || !/^[A-Z]+\s+\S+\s+HTTP\/\d(?:\.\d)?\r?\n?$/i.test(firstLine[0])) {
    throw new Error("请求报文不完整,无法送入请求重发");
  }
  const request = splitRequestText(raw.slice(firstLine[0].length));
  let host = exchange.host;
  try {
    host = new URL(exchange.url).host || host;
  } catch {
    /* 相对/旧格式 URL 回退索引里的 host */
  }
  const headersText = getHostHeader(request.headersText) ? request.headersText : setHostHeader(request.headersText, host);
  const requestText = `${firstLine[0].trimEnd()}\n${joinRequestText(headersText, request.body)}`;
  return { requestText, targetOrigin: connectionOrigin(exchange.url) };
}

// ---- 持久化(手动,Phase 1 惯例:try/catch 静默) ----

interface PersistedWorkspace {
  version: 1;
  requestText: string;
  targetOrigin: string;
  useRecordingProxy: boolean;
  insecure: boolean;
  response: RepeaterSendResult | null;
  history: RepeaterHistoryEntry[];
}

function truncateBody(result: RepeaterSendResult): RepeaterSendResult {
  if (result.body.length <= REPEATER_MAX_RESPONSE_CHARS) return result;
  return { ...result, body: result.body.slice(0, REPEATER_MAX_RESPONSE_CHARS), bodyTruncated: true };
}

interface RawSendResult {
  status?: number;
  status_text?: string;
  proto?: string;
  headers?: Record<string, string[]>;
  body?: string;
  body_truncated?: boolean;
  body_bytes?: number;
  elapsed_ms?: number;
  url?: string;
  error?: string;
}

function mapSendResult(raw: RawSendResult): RepeaterSendResult {
  return {
    status: Number(raw.status ?? 0),
    statusText: raw.status_text ?? "",
    proto: raw.proto ?? "",
    headers: raw.headers ?? {},
    body: raw.body ?? "",
    bodyTruncated: Boolean(raw.body_truncated),
    bodyBytes: Number(raw.body_bytes ?? 0),
    elapsedMs: Number(raw.elapsed_ms ?? 0),
    url: raw.url ?? "",
    error: raw.error || undefined,
  };
}

let idSeq = 0;

/** 本地 id(HTTP LAN 场景可能没有 crypto.randomUUID,退回时间序列)。 */
export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `rp-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;
}

function loadPersisted(): Partial<PersistedWorkspace> | null {
  try {
    const raw = localStorage.getItem(REPEATER_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<PersistedWorkspace>;
  } catch {
    return null; // 损坏存档回退空草稿
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** 打字防抖落盘(上游 flush 300ms 语义,避免每键一把 JSON.stringify)。 */
function persistSoon(s: Parameters<typeof persist>[0]): void {
  if (persistTimer != null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persist(s);
  }, 300);
}

/** 立即落盘并取消挂起的防抖(seed/send/历史等结构化操作)。 */
function persistNow(s: Parameters<typeof persist>[0]): void {
  if (persistTimer != null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persist(s);
}

function persist(s: {
  requestText: string;
  targetOrigin: string;
  useRecordingProxy: boolean;
  insecure: boolean;
  response: RepeaterSendResult | null;
  history: RepeaterHistoryEntry[];
}): void {
  const payload: PersistedWorkspace = {
    version: 1,
    requestText: s.requestText,
    targetOrigin: s.targetOrigin,
    useRecordingProxy: s.useRecordingProxy,
    insecure: s.insecure,
    response: s.response ? truncateBody(s.response) : null,
    history: s.history.slice(0, REPEATER_MAX_HISTORY).map((e) => ({ ...e, response: truncateBody(e.response) })),
  };
  try {
    localStorage.setItem(REPEATER_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 配额/隐私模式失败静默(草稿仍在内存)
  }
}

interface RepeaterState {
  /** localStorage 是否已恢复(首次访问任意 getter/action 前由组件调 hydrate) */
  hydrated: boolean;
  /** 请求编辑器原文(textarea 单一数据源) */
  requestText: string;
  /** 相对路径补全用的目标 origin(seed 时按 exchange.url 回填,可编辑) */
  targetOrigin: string;
  /** 原文的结构化镜像;解析失败为 null(草稿仍保留,send 时再校验) */
  parsed: RepeaterParsed | null;
  /** 走录制代理(默认开)与忽略自签证书 */
  useRecordingProxy: boolean;
  insecure: boolean;
  /** 最近一次发送的响应 */
  response: RepeaterSendResult | null;
  sending: boolean;
  /** seed/send 的失败文案 */
  error: string | null;
  history: RepeaterHistoryEntry[];

  hydrate: () => void;
  setRequestText: (text: string) => void;
  /** HTTP 拦截页「发送到重放器」入口:语义 = setRequestText(解析结构化,未完成报文保留文本) */
  importRaw: (raw: string) => void;
  /** 「发送到 Fuzzer」:当前报文 → fuzzer 模板草稿(组件随后跳 /fuzzer) */
  sendToFuzzer: () => void;
  setTargetOrigin: (origin: string) => void;
  toggleRecordingProxy: () => void;
  toggleInsecure: () => void;
  /** 行操作「发送到 Repeater」:流量原文 → 工作台草稿;失败返回 false(error 置原因) */
  seedFromEvidence: (exchange: TrafficExchange, rawReq: string) => boolean;
  /** 解析原文 → POST /repeater/send;成功记响应 + 历史(封顶 20) */
  send: () => Promise<boolean>;
  /** 从历史还原请求与响应 */
  restoreHistory: (id: string) => void;
  clearHistory: () => void;
  /** 清空草稿(响应/错误一并清,历史保留) */
  clearDraft: () => void;
  /** 测试与登出用:清内存态(不动 localStorage) */
  reset: () => void;
}

const EMPTY_DRAFT = { requestText: "", targetOrigin: "", parsed: null as RepeaterParsed | null };

export const useRepeaterStore = create<RepeaterState>()((set, get) => ({
  hydrated: false,
  requestText: "",
  targetOrigin: "",
  parsed: null,
  useRecordingProxy: true,
  insecure: false,
  response: null,
  sending: false,
  error: null,
  history: [],

  hydrate: () => {
    if (get().hydrated) return;
    const saved = loadPersisted();
    set({
      hydrated: true,
      requestText: saved?.requestText ?? "",
      targetOrigin: saved?.targetOrigin ?? "",
      useRecordingProxy: saved?.useRecordingProxy ?? true,
      insecure: Boolean(saved?.insecure),
      response: saved?.response ?? null,
      history: Array.isArray(saved?.history) ? saved!.history.slice(0, REPEATER_MAX_HISTORY) : [],
      parsed: (() => {
        const text = saved?.requestText ?? "";
        if (!text) return null;
        try {
          return parseRawRequest(text, saved?.targetOrigin ?? "");
        } catch {
          return null; // 未写完的草稿保留文本,镜像置空
        }
      })(),
    });
  },

  setRequestText: (text) => {
    let parsed: RepeaterParsed | null = null;
    try {
      parsed = parseRawRequest(text, get().targetOrigin);
    } catch {
      // 保留未完成草稿,不发错误提示(send 时才校验,上游同语义)
    }
    set({ requestText: text, parsed });
    persistSoon(get());
  },

  importRaw: (raw) => {
    get().setRequestText(raw);
  },

  sendToFuzzer: () => {
    useFuzzStore.getState().importTemplate(get().requestText);
  },

  setTargetOrigin: (origin) => set({ targetOrigin: origin }),

  toggleRecordingProxy: () => set({ useRecordingProxy: !get().useRecordingProxy }),

  toggleInsecure: () => set({ insecure: !get().insecure }),

  seedFromEvidence: (exchange, rawReq) => {
    // 先恢复存档再播种:用户可能没进过工作台页,直接从流量页「发送到 Repeater」,
    // 不 hydrate 会拿空内存态落盘,把已存草稿/历史冲掉(上游 current() 的 hydrate 语义)
    get().hydrate();
    try {
      const { requestText, targetOrigin } = requestFromTraffic(rawReq, exchange);
      const parsed = parseRawRequest(requestText, targetOrigin);
      // 新草稿:清掉上一次的响应与错误(单工作台语义,对齐上游"新 tab"的空响应初值)
      set({ requestText, targetOrigin, parsed, response: null, error: null });
      persistNow(get());
      return true;
    } catch (e) {
      set({ error: e instanceof Error ? e.message : "请求报文不完整,无法送入请求重发" });
      return false;
    }
  },

  send: async () => {
    const { requestText, targetOrigin, useRecordingProxy, insecure, sending } = get();
    if (sending) return false;
    let parsed: RepeaterParsed;
    try {
      parsed = parseRawRequest(requestText, targetOrigin);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : "请求报文不完整" });
      return false;
    }
    set({ sending: true, error: null });
    try {
      const raw = await api<RawSendResult>("/api/repeater/send", {
        method: "POST",
        body: JSON.stringify({
          method: parsed.method,
          http_version: parsed.httpVersion,
          url: parsed.url,
          headers: parseHeadersText(parsed.headersText),
          // 正文原文透传,不做任何编码/转写(server 侧按文本原样发出)
          body: parsed.body,
          insecure_skip_verify: insecure,
          use_recording_proxy: useRecordingProxy,
        }),
      });
      const response = mapSendResult(raw);
      const entry: RepeaterHistoryEntry = {
        id: newId(),
        at: new Date().toISOString(),
        method: parsed.method,
        url: parsed.url,
        requestText,
        response,
      };
      const history = [entry, ...get().history].slice(0, REPEATER_MAX_HISTORY);
      set({ response, history, sending: false, error: null, parsed });
      persistNow(get());
      return true;
    } catch (e) {
      // 传输/信封错误:不记历史(上游仅 completeSend 记录),错误文案进响应面板上方
      set({ sending: false, error: e instanceof ApiError ? e.message : "发送失败" });
      return false;
    }
  },

  restoreHistory: (id) => {
    const entry = get().history.find((e) => e.id === id);
    if (!entry) return;
    set({ requestText: entry.requestText, response: entry.response, error: null });
    persistNow(get());
  },

  clearHistory: () => {
    set({ history: [] });
    persistNow(get());
  },

  clearDraft: () => {
    set({ ...EMPTY_DRAFT, response: null, error: null });
    persistNow(get());
  },

  reset: () => {
    // 取消挂起的防抖落盘(测试隔离/登出场景不把旧草稿写回)
    if (persistTimer != null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    set({
      hydrated: false,
      ...EMPTY_DRAFT,
      useRecordingProxy: true,
      insecure: false,
      response: null,
      sending: false,
      error: null,
      history: [],
    });
  },
}));
