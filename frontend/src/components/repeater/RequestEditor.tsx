// components/repeater/RequestEditor.tsx — 请求编辑器(原文 textarea)。
// 语义对照 up:web/src/components/repeater/repeater-editor.tsx(6997a46):
// - 原文单一数据源(首行 METHOD path HTTP/x.y + 头 + 空行 + 正文),编辑时不校验、
//   不改写文本(未完成草稿照常保留),send 时才 parseRawRequest 校验
// - 结构化镜像(method/url)仅作目标提示;发送选项:录制代理 / 忽略自签证书
import { Loader2, Send } from "lucide-react";
import { useRepeaterStore } from "../../stores/useRepeaterStore";

export default function RequestEditor() {
  const requestText = useRepeaterStore((s) => s.requestText);
  const parsed = useRepeaterStore((s) => s.parsed);
  const targetOrigin = useRepeaterStore((s) => s.targetOrigin);
  const useRecordingProxy = useRepeaterStore((s) => s.useRecordingProxy);
  const insecure = useRepeaterStore((s) => s.insecure);
  const sending = useRepeaterStore((s) => s.sending);
  const error = useRepeaterStore((s) => s.error);
  const setRequestText = useRepeaterStore((s) => s.setRequestText);
  const toggleRecordingProxy = useRepeaterStore((s) => s.toggleRecordingProxy);
  const toggleInsecure = useRepeaterStore((s) => s.toggleInsecure);
  const send = useRepeaterStore((s) => s.send);

  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2" aria-label="请求编辑器">
      {/* 目标行:解析出的 method + URL(草稿未完成时给引导文案) */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span className="text-slate-400 dark:text-slate-500">发送目标</span>
        {parsed ? (
          <>
            <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800">
              {parsed.method}
            </span>
            <span className="min-w-0 truncate font-mono text-slate-700 dark:text-slate-200" title={parsed.url}>
              {parsed.url}
            </span>
          </>
        ) : (
          <span className="text-slate-400 dark:text-slate-500">
            粘贴原始请求(首行如 POST /path HTTP/1.1),或从流量页点「发送到 Repeater」
          </span>
        )}
        {targetOrigin && (
          <span className="ml-auto truncate font-mono text-[11px] text-slate-400 dark:text-slate-500" title={targetOrigin}>
            origin:{targetOrigin}
          </span>
        )}
      </div>

      <textarea
        aria-label="请求原文"
        value={requestText}
        onChange={(e) => setRequestText(e.target.value)}
        spellCheck={false}
        placeholder={"POST /api/login HTTP/1.1\nHost: target.example.com\nContent-Type: application/json\n\n{\"user\":\"admin\"}"}
        className="input min-h-64 flex-1 resize-none font-mono text-xs leading-5"
      />

      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={useRecordingProxy} onChange={toggleRecordingProxy} />
          走录制代理(回放会重新入抓包)
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={insecure} onChange={toggleInsecure} />
          忽略自签证书
        </label>
        {error && <span className="min-w-0 flex-1 truncate text-red-600 dark:text-red-400">{error}</span>}
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending}
          className="ml-auto inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          {sending ? "发送中…" : "发送请求"}
        </button>
      </div>
    </section>
  );
}
