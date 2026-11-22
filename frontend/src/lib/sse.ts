// lib/sse.ts — EventSource 封装。
// 浏览器原生 EventSource 断线自动重连;鉴权走 ?token= 查询参数
// (server/auth.go extractToken 的第三分支,SSE 无法自定义请求头)。
// Task 2 扩展(向后兼容):since 续传游标拼 query;events 按名监听(侧问
// snapshot/cleared);onOpen 连接打开回调。默认仍只监听 message。

import { apiBase, getApiToken } from "./api";

export interface OpenSSEOptions {
  /** 续传游标(如活动流最后 seq / Last-Event-ID),拼进 query */
  since?: string | number;
  /** 命名事件列表:按名 addEventListener 并以事件名分发;缺省监听 message */
  events?: string[];
  /** 连接建立(es.onopen)回调 */
  onOpen?: () => void;
  /** 连接错误(es.onerror)回调;原生 EventSource 会自动重连,调用方可据此提示断开状态 */
  onError?: (ev?: unknown) => void;
}

/** 订阅 SSE 流;返回关闭函数。data 为 JSON 解析结果(失败时透传原始字符串),event 为事件名。 */
export function openSSE(
  path: string,
  onEvent: (data: unknown, event: string) => void,
  opts?: OpenSSEOptions,
): () => void {
  const t = getApiToken();
  let url = apiBase() + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(t ?? "");
  if (opts?.since !== undefined) url += "&since=" + encodeURIComponent(String(opts.since));

  const es = new EventSource(url);
  if (opts?.onOpen) es.onopen = () => opts.onOpen!();
  if (opts?.onError) es.onerror = (ev: Event) => opts.onError!(ev);

  const parse = (raw: string): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  const cleanups: (() => void)[] = [];
  if (opts?.events?.length) {
    for (const name of opts.events) {
      const handler = (ev: Event) => {
        onEvent(parse((ev as MessageEvent).data), name);
      };
      es.addEventListener(name, handler);
      cleanups.push(() => es.removeEventListener(name, handler));
    }
  } else {
    es.onmessage = (ev: MessageEvent) => {
      onEvent(parse(ev.data), "message");
    };
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
    es.close();
  };
}
