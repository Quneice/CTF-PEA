// lib/sse.ts — EventSource 封装。
// 浏览器原生 EventSource 断线自动重连;鉴权走 ?token= 查询参数
// (server/auth.go extractToken 的第三分支,SSE 无法自定义请求头)。

import { apiBase, getApiToken } from "./api";

/** 订阅 SSE 流;返回关闭函数。data 为 JSON 解析结果(失败时透传原始字符串)。 */
export function openSSE(path: string, onEvent: (data: unknown) => void): () => void {
  const t = getApiToken();
  const url = apiBase() + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(t ?? "");
  const es = new EventSource(url);
  es.onmessage = (ev: MessageEvent) => {
    let data: unknown;
    try {
      data = JSON.parse(ev.data);
    } catch {
      data = ev.data;
    }
    onEvent(data);
  };
  return () => es.close();
}
