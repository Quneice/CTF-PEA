// components/fuzzer/FuzzPositionsPanel.tsx — 每个占位符位置的 payload 源配置:
// 内置字典(dicts 服务,边车代理后由前端解析词条)或粘贴文本(每行一条)。
import { useEffect, useState } from "react";
import { listDictionaries } from "../../lib/dictionaryTypes";
import { useFuzzStore, type FuzzPayloadSource } from "../../stores/useFuzzStore";

const BTN =
  "inline-flex items-center rounded-md border px-2 py-0.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800";
const INPUT =
  "rounded-md border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-slate-700";

export default function FuzzPositionsPanel({ positions }: { positions: string[] }) {
  const payloadSources = useFuzzStore((s) => s.payloadSources);
  const setRawPayloads = useFuzzStore((s) => s.setRawPayloads);
  const loadDictEntries = useFuzzStore((s) => s.loadDictEntries);
  const resolvedPayloads = useFuzzStore((s) => s.resolvedPayloads);
  const [dicts, setDicts] = useState<{ id: string; name: string; count: number }[]>([]);
  const [dictError, setDictError] = useState("");

  useEffect(() => {
    listDictionaries('path')
      .then((list) =>
        setDicts(list.map((d) => ({ id: d.id, name: d.name, count: d.count }))),
      )
      .catch(() => setDictError("字典服务不可用(仅边车模式提供)"));
  }, []);

  function sourceOf(pos: string): FuzzPayloadSource {
    return payloadSources[pos] ?? { kind: "raw", text: "" };
  }

  return (
    <div className="flex flex-col gap-2">
      {positions.map((pos) => {
        const src = sourceOf(pos);
        const count = resolvedPayloads[pos]?.length ?? 0;
        return (
          <div
            key={pos}
            className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-2 dark:border-slate-800"
          >
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-slate-800">{pos}</span>
              <button
                type="button"
                className={BTN + (src.kind === "raw" ? " border-emerald-400 text-emerald-700 dark:text-emerald-300" : " border-slate-300 text-slate-500 dark:border-slate-700")}
                onClick={() => setRawPayloads(pos, payloadSources[pos]?.kind === "raw" ? payloadSources[pos].text : "")}
              >
                粘贴文本
              </button>
              <button
                type="button"
                className={BTN + (src.kind === "dict" ? " border-emerald-400 text-emerald-700 dark:text-emerald-300" : " border-slate-300 text-slate-500 dark:border-slate-700")}
                onClick={() => {
                  const first = dicts[0]?.id;
                  if (first) void loadDictEntries(pos, first);
                }}
                disabled={dicts.length === 0}
                title={dicts.length === 0 ? dictError || "没有可用字典" : `使用字典 ${dicts[0].name}(${dicts[0].count} 条)`}
              >
                内置字典
              </button>
              <span className="ml-auto text-[11px] text-slate-400">{count} 条</span>
            </div>
            <textarea
              aria-label={`位置 ${pos} 的字典(每行一个)`}
              className="h-20 resize-none rounded-md border border-slate-300 bg-transparent p-1.5 font-mono text-xs dark:border-slate-700"
              spellCheck={false}
              value={src.kind === "raw" ? src.text : (resolvedPayloads[pos] ?? []).join("\n")}
              onChange={(e) => setRawPayloads(pos, e.target.value)}
              placeholder={"admin\nroot\ntest"}
            />
            {dicts.length > 0 && src.kind === "dict" ? (
              <select
                className={INPUT}
                value={payloadSources[pos]?.kind === "dict" ? payloadSources[pos].dictId : ""}
                onChange={(e) => void loadDictEntries(pos, e.target.value)}
              >
                {dicts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}({d.count})
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
