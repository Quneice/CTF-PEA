// components/traffic/FindingTrafficPanel.tsx — 漏洞证据流量面板。
// 语义对照 up:web/src/components/finding-traffic-panel.tsx(6997a46):
// 证据列表(按顺序)+ 查看报文 + role/note 编辑(PATCH 带 version 乐观锁)
// + 上移/下移(PUT order,body {binding_ids,version})+ 解除绑定(DELETE 带 version)
// + 两个绑定入口(全局流量挑选 / 跨发现复用)。
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Link2, Plus } from "lucide-react";
import { formatDate } from "../../lib/formatters";
import type { FindingTrafficBinding, TrafficEvidenceRole } from "../../lib/types";
import { useFindingTrafficStore, TRAFFIC_ROLE_LABELS, TRAFFIC_ROLES } from "../../stores/useFindingTrafficStore";
import { useToastStore } from "../../stores/useToastStore";
import ConfirmDialog from "../common/ConfirmDialog";
import EmptyState from "../common/EmptyState";
import Modal from "../common/Modal";
import Select from "../common/Select";
import LinkTrafficDialog from "./LinkTrafficDialog";
import TrafficEvidenceViewer from "./TrafficEvidenceViewer";
import TrafficPickerDialog from "./TrafficPickerDialog";

/** 角色徽章配色(slate+emerald+dark 双写;proof 用 emerald 主张)。 */
function roleBadgeClass(role: TrafficEvidenceRole): string {
  switch (role) {
    case "proof":
      return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
    case "baseline":
      return "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300";
    case "verification":
      return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300";
    default:
      return "border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
  }
}

function BindingRow({
  binding,
  index,
  count,
  readOnly,
  busy,
  onPreview,
  onEdit,
  onMove,
  onRemove,
}: {
  binding: FindingTrafficBinding;
  index: number;
  count: number;
  readOnly: boolean;
  busy: boolean;
  onPreview: () => void;
  onEdit: () => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded border px-1.5 py-0.5 text-xs ${roleBadgeClass(binding.role)}`}>
          {index + 1}. {TRAFFIC_ROLE_LABELS[binding.role]}
        </span>
        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
          {binding.snapshot.method} · {binding.snapshot.status}
        </span>
        <span className="text-xs text-slate-400 dark:text-slate-500">证据 #{binding.id}</span>
        {readOnly && (
          <span className="rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            继承证据 · 只读
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onPreview}
        className="break-all text-left font-mono text-xs text-slate-700 hover:text-emerald-700 dark:text-slate-300 dark:hover:text-emerald-400"
      >
        {binding.snapshot.url || "(无 URL)"}
      </button>
      {binding.note && <p className="whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{binding.note}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-400 dark:text-slate-500">
          采集时间：
          {binding.snapshot.capturedAt > 0
            ? formatDate(new Date(binding.snapshot.capturedAt * 1000).toISOString())
            : "未知"}
        </span>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={onPreview}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            查看报文
          </button>
          {!readOnly && (
            <>
              <button
                type="button"
                onClick={onEdit}
                disabled={busy}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                编辑说明
              </button>
              <button
                type="button"
                aria-label={`上移证据 ${binding.id}`}
                disabled={busy || index === 0}
                onClick={() => onMove(-1)}
                className="rounded-md border border-slate-300 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label={`下移证据 ${binding.id}`}
                disabled={busy || index === count - 1}
                onClick={() => onMove(1)}
                className="rounded-md border border-slate-300 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onRemove}
                disabled={busy}
                className="rounded-md border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
              >
                解除绑定
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface FindingTrafficPanelProps {
  findingId: string;
  /** 继承等只读场景:隐藏写操作 */
  readOnly?: boolean;
}

export default function FindingTrafficPanel({ findingId, readOnly = false }: FindingTrafficPanelProps) {
  const bindings = useFindingTrafficStore((s) => s.bindings);
  const version = useFindingTrafficStore((s) => s.version);
  const loading = useFindingTrafficStore((s) => s.loading);
  const error = useFindingTrafficStore((s) => s.error);
  const mutating = useFindingTrafficStore((s) => s.mutating);
  const mutateError = useFindingTrafficStore((s) => s.mutateError);
  const conflict = useFindingTrafficStore((s) => s.conflict);
  const load = useFindingTrafficStore((s) => s.load);
  const update = useFindingTrafficStore((s) => s.update);
  const remove = useFindingTrafficStore((s) => s.remove);
  const reorder = useFindingTrafficStore((s) => s.reorder);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [editing, setEditing] = useState<FindingTrafficBinding | null>(null);
  const [editRole, setEditRole] = useState<TrafficEvidenceRole>("supporting");
  const [editNote, setEditNote] = useState("");
  const [removing, setRemoving] = useState<FindingTrafficBinding | null>(null);

  useEffect(() => {
    if (!findingId) return;
    void load(findingId);
  }, [findingId, load]);

  /** 写失败统一提示:冲突/错误文案弹 toast(行内横幅会被弹窗遮住)。 */
  function toastFailure(ok: boolean): void {
    if (ok) return;
    const s = useFindingTrafficStore.getState();
    useToastStore.getState().push(s.conflict ?? s.mutateError ?? "操作失败", "error");
  }

  function move(index: number, delta: number) {
    const ids = bindings.map((b) => b.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    void reorder(findingId, ids).then(toastFailure);
  }

  async function saveEdit() {
    if (!editing) return;
    const ok = await update(findingId, editing.id, { role: editRole, note: editNote });
    toastFailure(ok);
    if (ok) setEditing(null);
    // 409 冲突时保持弹窗打开:清单已自动刷新,用户可直接重试保存(带新 version)
  }

  async function confirmRemove() {
    if (!removing) return;
    const ok = await remove(findingId, removing.id);
    toastFailure(ok);
    if (ok) setRemoving(null);
  }

  const busy = mutating;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            关联流量（{bindings.length}）
            {!readOnly && <span className="ml-2 text-xs font-normal text-slate-400 dark:text-slate-500">证据版本 v{version}</span>}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            按复现顺序组织请求与响应。清理原始流量后，已绑定证据仍然保留。
          </p>
        </div>
        {!readOnly && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              绑定流量
            </button>
            <button
              type="button"
              onClick={() => setLinkOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Link2 className="h-3.5 w-3.5" />
              跨发现绑定
            </button>
          </div>
        )}
      </div>

      {(error || conflict || mutateError) && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error || conflict || mutateError}
          {error && (
            <button type="button" className="ml-2 underline" onClick={() => void load(findingId)}>
              重试
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="h-28 w-full animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : bindings.length === 0 ? (
        <EmptyState
          title="暂无关联流量"
          hint="可绑定正常对照、漏洞证明和补充验证请求。"
          action={
            !readOnly ? (
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
              >
                绑定流量
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {bindings.map((b, i) => (
            <BindingRow
              key={b.id}
              binding={b}
              index={i}
              count={bindings.length}
              readOnly={readOnly}
              busy={busy}
              onPreview={() => setPreviewId(b.id)}
              onEdit={() => {
                setEditing(b);
                setEditRole(b.role);
                setEditNote(b.note);
              }}
              onMove={(delta) => move(i, delta)}
              onRemove={() => setRemoving(b)}
            />
          ))}
        </div>
      )}

      {/* 绑定入口 1:全局流量挑选 */}
      <TrafficPickerDialog findingId={findingId} open={pickerOpen} onClose={() => setPickerOpen(false)} />
      {/* 绑定入口 2:跨发现复用证据 */}
      <LinkTrafficDialog findingId={findingId} open={linkOpen} onClose={() => setLinkOpen(false)} />
      {/* 查看器(详情+分页) */}
      <TrafficEvidenceViewer findingId={findingId} bindingId={previewId} onClose={() => setPreviewId(null)} />

      {/* role/note 编辑(乐观锁:store 写操作自动携带当前 version) */}
      <Modal open={editing !== null} onClose={() => !busy && setEditing(null)} title="编辑流量证据" width="28rem">
        {editing && (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">说明这组请求/响应如何支持漏洞结论。</p>
            <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
              用途
              <Select
                value={editRole}
                options={TRAFFIC_ROLES.map((r) => ({ value: r, label: TRAFFIC_ROLE_LABELS[r] }))}
                onChange={(v) => setEditRole(v as TrafficEvidenceRole)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-500 dark:text-slate-400">
              证据说明
              <textarea
                className="input min-h-24"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="例：该请求触发报错回显，确认注入点在 sort 参数"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditing(null)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveEdit()}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存说明
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* 解除绑定确认 */}
      <ConfirmDialog
        open={removing !== null}
        title="解除绑定"
        message={`确认解除证据 #${removing?.id ?? ""} 与当前漏洞的绑定?原始抓包记录不会被删除。`}
        danger
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoving(null)}
      />
    </section>
  );
}
