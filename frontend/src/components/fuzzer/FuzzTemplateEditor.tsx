// components/fuzzer/FuzzTemplateEditor.tsx — raw 请求模板编辑器 + 占位符 chips。
// 占位符语法 {{name}},请求行必须绝对 URL(与重放器一致)。
import { useEffect, useRef, useState } from "react";
import { parseFuzzPositions, useFuzzStore } from "../../stores/useFuzzStore";

export default function FuzzTemplateEditor() {
  const templateText = useFuzzStore((s) => s.templateText);
  const setTemplate = useFuzzStore((s) => s.setTemplate);
  const [text, setText] = useState(templateText);
  const [positions, setPositions] = useState<string[]>(() => parseFuzzPositions(templateText));
  const timer = useRef<number | null>(null);

  // 外部导入(重放器草稿)同步进本地编辑态
  useEffect(() => {
    if (templateText !== text && templateText !== text.trimEnd()) {
      setText(templateText);
      setPositions(parseFuzzPositions(templateText));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateText]);

  function onChange(v: string) {
    setText(v);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setTemplate(v);
      setPositions(parseFuzzPositions(v));
    }, 250);
  }

  const firstLine = text.split("\n")[0] ?? "";
  const preview = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/.exec(firstLine);

  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
        <span>占位符:</span>
        {positions.length === 0 ? (
          <span className="text-slate-400">无(在报文里用 {'{{名称}}'} 标记 payload 位置)</span>
        ) : (
          positions.map((p) => (
            <span key={p} className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
              {p}
            </span>
          ))
        )}
        {preview ? (
          <span className="ml-auto font-mono text-[11px] text-slate-400">
            {preview[1]} {decodeURIComponent(preview[2]).slice(0, 60)}
          </span>
        ) : null}
      </div>
      <textarea
        aria-label="请求模板"
        className="min-h-40 flex-1 resize-none rounded-md border border-slate-300 bg-transparent p-2 font-mono text-xs dark:border-slate-700"
        spellCheck={false}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'GET http://target.local/login?user={{user}} HTTP/1.1\r\nHost: target.local\r\nContent-Length: 15\r\n\r\npwd={{pwd}}&go=1'}
      />
    </div>
  );
}
