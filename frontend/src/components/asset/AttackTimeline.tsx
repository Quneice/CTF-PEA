import type { AttackStep } from "@/lib/types";

export default function AttackTimeline({ steps }: { steps: AttackStep[] }) {
  if (steps.length === 0) return <p className="text-xs text-slate-400">暂无攻击时间线</p>;
  return (
    <ol className="space-y-2 border-l border-slate-200 pl-3 text-sm dark:border-slate-800">
      {steps.map((s) => (
        <li key={s.id} className="relative">
          <span className="absolute -left-[17px] top-1.5 h-2 w-2 rounded-full bg-emerald-500" />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
              {s.stepType}
            </span>
            <span className="font-medium">{s.title}</span>
            {s.occurredAt ? <span className="ml-auto text-[10px] text-slate-400">{s.occurredAt}</span> : null}
          </div>
          {s.description ? <p className="text-xs text-slate-500">{s.description}</p> : null}
        </li>
      ))}
    </ol>
  );
}
