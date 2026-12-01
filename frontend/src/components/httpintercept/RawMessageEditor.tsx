// components/httpintercept/RawMessageEditor.tsx — 选中挂起项的 raw 报文编辑器:
// 编辑草稿 → 放行/修改后放行/丢弃;或整份送入重放器再加工。
// 注意:改目标 host 需编辑请求行绝对 URL(Burp 同语义);raw 为 UTF-8 文本,
// 含二进制字节时报文会被替换符破坏,编辑器给出提示(见账本裁定)。
import { useNavigate } from "react-router-dom";
import { decodePendingRaw, useHttpInterceptStore, type InterceptAction } from "../../stores/useHttpInterceptStore";
import { useToastStore } from "../../stores/useToastStore";
import { useRepeaterStore } from "../../stores/useRepeaterStore";

const BTN =
  "inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";

export default function RawMessageEditor() {
  const pending = useHttpInterceptStore((s) => s.pending);
  const selectedId = useHttpInterceptStore((s) => s.selectedId);
  const drafts = useHttpInterceptStore((s) => s.drafts);
  const setDraft = useHttpInterceptStore((s) => s.setDraft);
  const decide = useHttpInterceptStore((s) => s.decide);
  const push = useToastStore((s) => s.push);
  const navigate = useNavigate();

  const entry = pending.find((e) => e.id === selectedId) ?? null;

  if (!entry) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-dashed border-slate-300 p-4 text-sm text-slate-400 dark:border-slate-700">
        选中左侧挂起项,在此查看/编辑原始报文
      </div>
    );
  }

  const value = drafts[entry.id] ?? decodePendingRaw(entry.raw);
  const maybeBinary = value.includes("�");

  async function send(action: InterceptAction) {
    const ok = await decide(entry!.id, action);
    if (ok) {
      push(action === "drop" ? "已丢弃" : "已放行", "success");
    } else {
      push(useHttpInterceptStore.getState().error ?? "决策失败", "error");
    }
  }

  function toRepeater() {
    useRepeaterStore.getState().importRaw(value);
    navigate("/repeater");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">{entry.method}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-500">{entry.url}</span>
        <button type="button" className={BTN} title="忽略编辑内容,按原始报文放行;要送出编辑结果请用「修改后放行」" onClick={() => void send("forward")}>
          放行
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500"
          onClick={() => void send("forward_modified")}
        >
          修改后放行
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md border border-rose-300 px-2.5 py-1 text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-900/30"
          onClick={() => void send("drop")}
        >
          丢弃
        </button>
        <button type="button" className={BTN} onClick={toRepeater}>
          发送到重放器
        </button>
      </div>
      {maybeBinary ? (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          报文含非 UTF-8 字节:文本编辑可能损坏二进制内容,建议仅放行或丢弃
        </p>
      ) : null}
      <textarea
        aria-label="报文编辑"
        className="min-h-0 flex-1 resize-none rounded-md border border-slate-300 bg-transparent p-2 font-mono text-xs dark:border-slate-700"
        spellCheck={false}
        value={value}
        onChange={(e) => setDraft(entry.id, e.target.value)}
      />
    </div>
  );
}
