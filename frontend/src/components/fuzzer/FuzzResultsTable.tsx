// components/fuzzer/FuzzResultsTable.tsx — 攻击结果表:#/payload/状态/长度/耗时,
// 过滤条(状态码前缀/长度区间/payload 子串),行点击抽屉看响应原文。
import { useState } from "react";
import Drawer from "../common/Drawer";
import ResizableTable from "../common/ResizableTable";
import { filterFuzzResults, useFuzzStore, type FuzzResultDto } from "../../stores/useFuzzStore";

const INPUT =
  "rounded-md border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-slate-700";

function comboText(r: FuzzResultDto): string {
  return Object.entries(r.combo ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
}

export default function FuzzResultsTable() {
  const results = useFuzzStore((s) => s.results);
  const filters = useFuzzStore((s) => s.filters);
  const setFilters = useFuzzStore((s) => s.setFilters);
  const dropped = useFuzzStore((s) => s.dropped);
  const [selected, setSelected] = useState<FuzzResultDto | null>(null);
  const rows = filterFuzzResults(results, filters);

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          状态码
          <input className={INPUT + " w-16"} value={filters.status} onChange={(e) => setFilters({ status: e.target.value })} placeholder="如 404 / 4" />
        </label>
        <label className="flex items-center gap-1">
          长度
          <input className={INPUT + " w-20"} type="number" value={filters.minLen} onChange={(e) => setFilters({ minLen: e.target.value })} placeholder="min" />
          –
          <input className={INPUT + " w-20"} type="number" value={filters.maxLen} onChange={(e) => setFilters({ maxLen: e.target.value })} placeholder="max" />
        </label>
        <label className="flex items-center gap-1">
          payload 包含
          <input className={INPUT + " w-32"} value={filters.contains} onChange={(e) => setFilters({ contains: e.target.value })} placeholder="子串" />
        </label>
        <span className="ml-auto text-slate-400">
          {rows.length}/{results.length} 条
          {dropped > 0 ? `(超上限丢弃 ${dropped})` : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-md border border-slate-200 dark:border-slate-800">
        <ResizableTable tableId="fuzz-results" className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <th className="w-12 px-2 py-1">#</th>
              <th className="px-2 py-1">payload</th>
              <th className="w-16 px-2 py-1">状态</th>
              <th className="w-20 px-2 py-1 text-right">长度</th>
              <th className="w-20 px-2 py-1 text-right">耗时</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.index}
                onClick={() => setSelected(r)}
                className={`cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60 ${
                  r.hit ? "bg-amber-50 dark:bg-amber-900/30" : ""
                }`}
              >
                <td className="px-2 py-1 tabular-nums text-slate-400">
                  {r.hit ? <span title="命中成功关键词">🎯</span> : null} {r.index + 1}
                </td>
                <td className="max-w-0 truncate px-2 py-1 font-mono" title={comboText(r)}>
                  {r.error ? <span className="text-rose-500">{r.error}</span> : comboText(r)}
                </td>
                <td className={`px-2 py-1 font-mono font-semibold ${r.status >= 400 ? "text-rose-500" : r.status >= 300 ? "text-amber-500" : r.status >= 200 ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"}`}>
                  {r.status || "—"}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">{r.resp_len}</td>
                <td className="px-2 py-1 text-right tabular-nums">{r.elapsed_ms}ms</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-2 py-8 text-center text-slate-400">
                  {results.length === 0 ? "还没有结果:启动攻击后这里实时追加" : "没有匹配过滤的结果"}
                </td>
              </tr>
            )}
          </tbody>
        </ResizableTable>
      </div>
      <Drawer open={selected != null} onClose={() => setSelected(null)} title={`响应 #${(selected?.index ?? 0) + 1}`} width="48rem">
        <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-all font-mono text-xs">{selected?.body}</pre>
      </Drawer>
    </div>
  );
}
