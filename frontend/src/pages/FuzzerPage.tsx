// pages/FuzzerPage.tsx — HTTP 爆破工作台(/fuzzer,Burp Intruder 类)。
// 模板 + 位置字典 → 后端引擎批量发送;结果经 SSE 实时追加(会话在后端,
// 离开页面攻击继续,回页重新挂接)。
import { useEffect, useState } from "react";
import { useToastStore } from "../stores/useToastStore";
import {
  estimateFuzzTotal,
  parseFuzzPositions,
  useFuzzStore,
} from "../stores/useFuzzStore";
import FuzzTemplateEditor from "../components/fuzzer/FuzzTemplateEditor";
import FuzzPositionsPanel from "../components/fuzzer/FuzzPositionsPanel";
import FuzzResultsTable from "../components/fuzzer/FuzzResultsTable";
import FuzzCaptchaPanel from "../components/fuzzer/FuzzCaptchaPanel";

const BTN_PRIMARY =
  "inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50";
const BTN =
  "inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";
const INPUT =
  "rounded-md border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-slate-700";

const MODES = [
  { value: "sniper", label: "Sniper(逐位置轮流)" },
  { value: "battering_ram", label: "Battering ram(同字典填全部)" },
  { value: "pitchfork", label: "Pitchfork(并行配对)" },
  { value: "cluster_bomb", label: "Cluster bomb(笛卡尔积)" },
];

export default function FuzzerPage() {
  const mode = useFuzzStore((s) => s.mode);
  const setMode = useFuzzStore((s) => s.setMode);
  const concurrency = useFuzzStore((s) => s.concurrency);
  const setConcurrency = useFuzzStore((s) => s.setConcurrency);
  const recordTraffic = useFuzzStore((s) => s.recordTraffic);
  const toggleRecordTraffic = useFuzzStore((s) => s.toggleRecordTraffic);
  const templateText = useFuzzStore((s) => s.templateText);
  const payloadSources = useFuzzStore((s) => s.payloadSources);
  const resolvedPayloads = useFuzzStore((s) => s.resolvedPayloads);
  const total = useFuzzStore((s) => s.total);
  const done = useFuzzStore((s) => s.done);
  const attackId = useFuzzStore((s) => s.attackId);
  const start = useFuzzStore((s) => s.start);
  const stop = useFuzzStore((s) => s.stop);
  const acquire = useFuzzStore((s) => s.acquire);
  const release = useFuzzStore((s) => s.release);
  const push = useToastStore((s) => s.push);
  const [busy, setBusy] = useState(false);

  // 已有攻击会话(页面回来重新挂接 SSE);卸载只退订,攻击继续
  useEffect(() => {
    if (useFuzzStore.getState().attackId) acquire();
    return () => release();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const positions = parseFuzzPositions(templateText);
  const sets: Record<string, string[]> = {};
  for (const p of positions) {
    const src = payloadSources[p];
    if (src?.kind === "raw") {
      const list = src.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (list.length > 0) sets[p] = list;
    } else if (src?.kind === "dict") {
      const list = resolvedPayloads[p];
      if (list?.length) sets[p] = list;
    }
  }
  const estimate = total > 0 ? total : estimateFuzzTotal(mode, positions, sets);

  async function onStart() {
    setBusy(true);
    try {
      const ok = await start();
      if (ok) push("攻击已启动", "success");
      else push(useFuzzStore.getState().error ?? "启动失败", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 overflow-auto p-2">
      <div className="grid min-h-0 grid-cols-1 gap-2 xl:grid-cols-2">
        <div className="flex min-h-0 flex-col gap-2 rounded-md border border-slate-200 p-2 dark:border-slate-800">
          <FuzzTemplateEditor />
          {positions.filter((p) => p !== "captcha").length > 0 && (
            <FuzzPositionsPanel positions={positions.filter((p) => p !== "captcha")} />
          )}
          <FuzzCaptchaPanel positions={positions} />
        </div>
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2 text-xs dark:border-slate-800">
          <label className="flex items-center gap-1">
            攻击模式
            <select className={INPUT} aria-label="攻击模式" value={mode} onChange={(e) => setMode(e.target.value)}>
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            并发
            <input
              className={INPUT + " w-16"}
              aria-label="并发数"
              type="number"
              min={1}
              max={50}
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value) || 1)}
            />
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" aria-label="记录到流量历史" checked={recordTraffic} onChange={() => toggleRecordTraffic()} />
            记录到流量历史
          </label>
          <span className="text-slate-500 dark:text-slate-400">
            预计总数 <span className="font-medium tabular-nums text-slate-700 dark:text-slate-200">{estimate}</span>
            {estimate > 100000 ? <span className="text-rose-500">(超上限 100000)</span> : null}
          </span>
          <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void onStart()}>
            启动攻击
          </button>
          <button type="button" className={BTN} disabled={!attackId || done} onClick={() => void stop()}>
            停止攻击
          </button>
          {attackId ? (
            <span className="text-slate-400">
              会话 {attackId}
              {done ? " · 已结束" : " · 进行中"}
            </span>
          ) : null}
          {useFuzzStore.getState().error ? (
            <p className="w-full text-rose-500">{useFuzzStore.getState().error}</p>
          ) : null}
        </div>
      </div>
      <FuzzResultsTable />
    </div>
  );
}
