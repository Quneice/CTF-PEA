// lib/chatSendMode.ts — 会话输入的发送/换行键位偏好(纯前端,localStorage 不入库,
// 语义对照 up:web/src/lib/chat-send-mode.ts)。同页订阅 emit:设置改完输入框即时生效。
import { useSyncExternalStore } from "react";

export type ChatSendMode = "enter" | "ctrl-enter";

export const CHAT_SEND_MODE_KEY = "ctf_pentest_chat_send_mode";
export const DEFAULT_CHAT_SEND_MODE: ChatSendMode = "enter";

export const CHAT_SEND_MODE_OPTIONS: { value: ChatSendMode; label: string }[] = [
  { value: "enter", label: "Enter 发送,Shift+Enter 换行" },
  { value: "ctrl-enter", label: "Ctrl+Enter 发送,Enter 换行" },
];

function parseMode(raw: string | null): ChatSendMode {
  return raw === "ctrl-enter" || raw === "enter" ? raw : DEFAULT_CHAT_SEND_MODE;
}

// 无 localStorage 环境(测试/受限 webview)的内存兜底:同页 set 仍即时生效。
let memoryMode: ChatSendMode | null = null;

function readMode(): ChatSendMode {
  if (memoryMode != null) return memoryMode;
  try {
    return parseMode(localStorage.getItem(CHAT_SEND_MODE_KEY));
  } catch {
    return DEFAULT_CHAT_SEND_MODE;
  }
}

// localStorage 的 storage 事件只在「其他」标签页触发;同页改动靠 listeners emit。
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function getSnapshot(): ChatSendMode {
  return readMode();
}

export function useChatSendMode(): ChatSendMode {
  return useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_CHAT_SEND_MODE);
}

export function setChatSendMode(mode: ChatSendMode) {
  memoryMode = mode;
  try {
    localStorage.setItem(CHAT_SEND_MODE_KEY, mode);
  } catch {
    // 无 localStorage 环境忽略;本页仍即时生效
  }
  for (const listener of listeners) listener();
}

/**
 * shouldSubmitOnKey 判断一次按键是否应当发送。
 * isComposing / keyCode 229 是输入法选字,必须放行,否则回车选词会误发送。
 * enter 模式只排除 Shift;ctrl-enter 模式同时接受 Ctrl 与 Cmd(macOS)。
 */
export function shouldSubmitOnKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; nativeEvent: { isComposing?: boolean; keyCode?: number } }, mode: ChatSendMode): boolean {
  if (e.key !== "Enter") return false;
  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return false;
  if (mode === "ctrl-enter") return e.ctrlKey || e.metaKey;
  return !e.shiftKey;
}
