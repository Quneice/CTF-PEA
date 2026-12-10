// components/traffic/LinkTrafficDialog.tsx — 按 host 跨发现批量绑定已有证据。
// 契约偏差(server 实测):GET /api/exploration/findings 不支持 host 参数
// (server/findings_groups.go findingFilterFromQuery 只有 q/severity/status/…)。
// 交互调整为:host 关键词走 q 检索 + 客户端按资产 label(host 出现在 URL/域名中)过滤;
// 选中目标发现后拉它的绑定清单,勾选复用证据 → POST 到当前漏洞
// body {traffic_refs:[{traffic_id,role,note}]}(traffic_id = 原始抓包记录 ID)。
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { ApiError, api } from "../../lib/api";
import type { FindingTrafficBinding, TrafficEvidenceRole } from "../../lib/types";
import { useFindingTrafficStore, TRAFFIC_ROLE_LABELS, type TrafficRefInput } from "../../stores/useFindingTrafficStore";
import Modal from "../common/Modal";

/** 从资产 label(URL / 域名 / IP)提取可比对的主机串,取不到回退原文。 */
function assetHost(label: string): string {
  try {
    return new URL(label).hostname.toLowerCase();
  } catch {
    return label.toLowerCase();
  }
}

interface RawFinding {
  id?: string;
  finding_id?: string;
  name?: string;
  vulnclass?: string;
  severity?: string;
  status?: string;
  summary?: string;
  inherited?: boolean;
  assets?: { label?: string }[];
}

interface RawTraffic {
  version?: number;
  bindings?: FindingTrafficBinding[];
}

interface LinkTrafficDialogProps {
  findingId: string;
  open: boolean;
  onClose: () => void;
}

export default function LinkTrafficDialog({ findingId, open, onClose }: LinkTrafficDialogProps) {
  const ownBindings = useFindingTrafficStore((s) => s.bindings);
  const mutating = useFindingTrafficStore((s) => s.mutating);
  const mutateError = useFindingTrafficStore((s) => s.mutateError);
  const conflict = useFindingTrafficStore((s) => s.conflict);
  const bind = useFindingTrafficStore((s) => s.bind);

  const [keyword, setKeyword] = useState("");
  const [findings, setFindings] = useState<RawFinding[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<RawFinding | null>(null);
  const [targetBindings, setTargetBindings] = useState<FindingTrafficBinding[]>([]);
  const [targetLoading, setTargetLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // 当前漏洞已绑定的原始流量 id,重复复用会被 server 去重,直接禁选
  const alreadyBound = useMemo(() => new Set(ownBindings.map((b) => b.snapshot.sourceTrafficId)), [ownBindings]);

  useEffect(() => {
    if (!open) return;
    setKeyword("");
    setFindings([]);
    setTarget(null);
    setTargetBindings([]);
    setSelected(new Set());
    setError("");
  }, [open, findingId]);

  // 关键词防抖 300ms 检索发现列表(q 为 server 唯一支持的文本检索入口)
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: "200" });
      if (keyword.trim()) params.set("q", keyword.trim());
      api<RawFinding[] | { items?: RawFinding[] }>(`/api/exploration/findings?${params.toString()}`)
        .then((res) => {
          if (!active) return;
          const items = Array.isArray(res) ? res : (res.items ?? []);
          setFindings(items);
          setLoading(false);
        })
        .catch((e: unknown) => {
          if (active) {
            setError(e instanceof ApiError ? e.message : "加载失败");
            setLoading(false);
          }
        });
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, keyword]);

  // host 侧过滤:server 无 host 参数,客户端按资产 label 的主机名比对(大小写不敏感)
  const hostFiltered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return findings.filter((f) => !f.inherited);
    return findings.filter(
      (f) =>
        !f.inherited &&
        ((f.assets ?? []).some((a) => assetHost(a.label ?? "").includes(kw)) ||
          (f.summary ?? "").toLowerCase().includes(kw) ||
          (f.name ?? "").toLowerCase().includes(kw) ||
          (f.vulnclass ?? "").toLowerCase().includes(kw)),
    );
  }, [findings, keyword]);

  async function pickTarget(f: RawFinding) {
    const fid = f.finding_id || f.id;
    if (!fid) return;
    setTarget(f);
    setTargetBindings([]);
    setSelected(new Set());
    setTargetLoading(true);
    try {
      const r = await api<RawTraffic>(`/api/exploration/findings/${encodeURIComponent(fid)}/traffic`);
      setTargetBindings(r.bindings ?? []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "加载失败");
    } finally {
      setTargetLoading(false);
    }
  }

  function toggleBinding(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function save() {
    const refs: TrafficRefInput[] = targetBindings
      .filter((b) => selected.has(b.id))
      .map((b) => ({
        trafficId: b.snapshot.sourceTrafficId,
        role: b.role as TrafficEvidenceRole,
        note: b.note,
      }));
    if (refs.length === 0) return;
    const ok = await bind(findingId, refs);
    if (ok) onClose();
  }

  if (!open) return null;
  const targetId = target ? target.finding_id || target.id : "";

  return (
    <Modal open onClose={onClose} title="跨发现绑定流量" width="40rem">
      <p className="-mt-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
        按 host / 关键词找到其他漏洞,把它们的证据批量复用到当前漏洞。继承漏洞为只读,不能作为来源。
      </p>
      <input
        className="input mb-3"
        value={keyword}
        placeholder="host / 名称 / 摘要 / 漏洞类别"
        onChange={(e) => setKeyword(e.target.value)}
      />
      {(error || conflict || mutateError) && (
        <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error || conflict || mutateError}</p>
      )}
      <div className="flex max-h-[40vh] flex-col gap-2 overflow-auto" aria-busy={loading}>
        {hostFiltered.map((f) => {
          const fid = f.finding_id || f.id;
          const active = targetId !== "" && targetId === fid;
          return (
            <button
              key={fid}
              type="button"
              aria-pressed={active}
              disabled={!fid}
              onClick={() => void pickTarget(f)}
              className={`rounded-lg border px-3 py-2 text-left ${
                active
                  ? "border-emerald-500 bg-emerald-50 dark:border-emerald-600 dark:bg-emerald-950"
                  : "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800"
              }`}
            >
              <span className="block text-sm font-medium text-slate-700 dark:text-slate-200">
                #{fid} {f.name || f.vulnclass}
              </span>
              <span className="mt-0.5 line-clamp-2 block text-xs text-slate-500 dark:text-slate-400">{f.summary}</span>
            </button>
          );
        })}
        {hostFiltered.length === 0 && (
          <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">
            {loading ? "加载中…" : "没有匹配的漏洞，请先登记漏洞"}
          </p>
        )}
      </div>
      {target && (
        <div className="mt-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <p className="mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            已选漏洞：#{targetId} {target.name || target.vulnclass} — 勾选要复用的证据
          </p>
          {targetLoading ? (
            <div className="h-16 w-full animate-pulse rounded-md bg-slate-100 dark:bg-slate-800" aria-busy="true" />
          ) : targetBindings.length === 0 ? (
            <p className="py-3 text-center text-xs text-slate-400 dark:text-slate-500">该漏洞暂无绑定流量</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {targetBindings.map((b) => {
                const bound = alreadyBound.has(b.snapshot.sourceTrafficId);
                return (
                  <label
                    key={b.id}
                    className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                      bound
                        ? "border-slate-100 opacity-60 dark:border-slate-800"
                        : "border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      disabled={bound}
                      checked={selected.has(b.id) || bound}
                      onChange={(e) => toggleBinding(b.id, e.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-slate-700 dark:text-slate-200">{TRAFFIC_ROLE_LABELS[b.role]}</span>
                      <span className="ml-2 break-all font-mono text-slate-500 dark:text-slate-400">{b.snapshot.url}</span>
                      {bound && <span className="ml-1 text-emerald-700 dark:text-emerald-400">（当前漏洞已绑定）</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          取消
        </button>
        <button
          type="button"
          disabled={mutating || selected.size === 0}
          onClick={() => void save()}
          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {mutating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          确认关联（{selected.size} 条）
        </button>
      </div>
    </Modal>
  );
}
