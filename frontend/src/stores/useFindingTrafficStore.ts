// stores/useFindingTrafficStore.ts — 漏洞证据流量绑定(乐观锁)。
// server 契约(server/finding_traffic.go):
// - GET    /api/exploration/findings/{id}/traffic                → FindingTraffic(清单 + version)
// - POST   同上,body {traffic_refs:[{traffic_id,role,note}]}(server db.TrafficRef 字段为 traffic_id)
// - PATCH  …/traffic/{binding_id},body {version,role?,note?}     — 乐观锁,409 = db.ErrEvidenceConflict
// - DELETE …/traffic/{binding_id},body {version}
// - PUT    …/traffic/order,body {binding_ids:string[],version}
// - GET    …/traffic/{binding_id}                                → {binding,request,response}
// - GET    …/traffic/{binding_id}/body?side=&offset=&length=     → preview(大报文分页,length 上限 8192)
// 乐观锁钉子:所有写操作携带当前 version;收到 409 时置 conflict 文案(含「冲突」)
// 并自动 load() 刷新清单,拿到服务端最新 version/bindings。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { FindingTrafficBinding, TrafficEvidenceRole } from "../lib/types";

export type TrafficSide = "request" | "response";

export const TRAFFIC_ROLE_LABELS: Record<TrafficEvidenceRole, string> = {
  baseline: "正常对照",
  proof: "漏洞证明",
  verification: "补充验证",
  supporting: "辅助证据",
};

export const TRAFFIC_ROLES = Object.keys(TRAFFIC_ROLE_LABELS) as TrafficEvidenceRole[];

/** 正文分段(evidencePreview,server/finding_traffic.go)。 */
export interface TrafficBodyPreview {
  content: string;
  offset: number;
  total: number;
  nextOffset: number;
  truncated: boolean;
  binary: boolean;
}

export interface FindingTrafficDetailData {
  binding: FindingTrafficBinding;
  request: TrafficBodyPreview;
  response: TrafficBodyPreview;
}

/** 绑定入参:traffic_id 是抓包记录 ID(POST body 里 server 期望 traffic_id 字段)。 */
export interface TrafficRefInput {
  trafficId: string;
  role?: TrafficEvidenceRole;
  note?: string;
}

// ---- server 原始形态(snake_case) ----

interface RawSnapshot {
  id?: string;
  source_traffic_id?: string;
  captured_at?: number;
  url?: string;
  method?: string;
  status?: number;
  content_type?: string;
  req_head?: string;
  resp_head?: string;
  req_hash?: string;
  resp_hash?: string;
  req_len?: number;
  resp_len?: number;
}

interface RawBinding {
  id?: number | string;
  finding_id?: number | string;
  snapshot_id?: string;
  role?: string;
  note?: string;
  position?: number;
  created_at?: string;
  snapshot?: RawSnapshot;
}

interface RawTraffic {
  finding_id?: number | string;
  version?: number;
  report_version?: number;
  bindings?: RawBinding[];
}

interface RawPreview {
  content?: string;
  offset?: number;
  total?: number;
  next_offset?: number;
  truncated?: boolean;
  binary?: boolean;
}

function mapSnapshot(s: RawSnapshot) {
  return {
    id: s.id ?? "",
    sourceTrafficId: s.source_traffic_id ?? "",
    capturedAt: Number(s.captured_at ?? 0),
    url: s.url ?? "",
    method: s.method ?? "",
    status: Number(s.status ?? 0),
    contentType: s.content_type ?? "",
    reqHead: s.req_head ?? "",
    respHead: s.resp_head ?? "",
    reqHash: s.req_hash ?? "",
    respHash: s.resp_hash ?? "",
    reqLen: Number(s.req_len ?? 0),
    respLen: Number(s.resp_len ?? 0),
  };
}

function mapBinding(b: RawBinding): FindingTrafficBinding {
  return {
    id: String(b.id ?? ""),
    findingId: String(b.finding_id ?? ""),
    snapshotId: b.snapshot_id ?? "",
    role: (b.role ?? "supporting") as FindingTrafficBinding["role"],
    note: b.note ?? "",
    position: Number(b.position ?? 0),
    createdAt: b.created_at ?? "",
    snapshot: mapSnapshot(b.snapshot ?? {}),
  };
}

function mapTraffic(r: RawTraffic) {
  return {
    findingId: String(r.finding_id ?? ""),
    version: Number(r.version ?? 0),
    reportVersion: Number(r.report_version ?? 0),
    bindings: (r.bindings ?? []).map(mapBinding),
  };
}

function mapPreview(p: RawPreview): TrafficBodyPreview {
  return {
    content: p.content ?? "",
    offset: Number(p.offset ?? 0),
    total: Number(p.total ?? 0),
    nextOffset: Number(p.next_offset ?? 0),
    truncated: Boolean(p.truncated),
    binary: Boolean(p.binary),
  };
}

function trafficPath(findingId: string): string {
  return `/api/exploration/findings/${encodeURIComponent(findingId)}/traffic`;
}

interface FindingTrafficState {
  /** 当前清单对应的 findingId(load 后回填) */
  findingId: string | null;
  /** 证据版本(乐观锁);写操作携带,成功/冲突刷新后回填 */
  version: number;
  reportVersion: number;
  bindings: FindingTrafficBinding[];
  loading: boolean;
  error: string | null;
  mutating: boolean;
  /** 写操作失败文案(非冲突) */
  mutateError: string | null;
  /** 409 冲突文案(含「冲突」);置上时清单已自动刷新 */
  conflict: string | null;
  /** 查看器详情(含两侧正文分段) */
  detail: FindingTrafficDetailData | null;
  detailLoading: boolean;
  detailError: string | null;
  /** 正在续拉正文的一侧(null=空闲) */
  bodyLoading: TrafficSide | null;

  load: (findingId: string) => Promise<void>;
  loadDetail: (findingId: string, bindingId: string) => Promise<void>;
  /** 关闭查看器时清掉详情(避免切换 binding 时闪现旧报文) */
  clearDetail: () => void;
  /** 滚动到底续拉下一页:按 detail[side].nextOffset 请求并追加拼接 content */
  loadMoreBody: (side: TrafficSide) => Promise<void>;
  bind: (findingId: string, refs: TrafficRefInput[]) => Promise<boolean>;
  update: (findingId: string, bindingId: string, patch: { role?: TrafficEvidenceRole; note?: string }) => Promise<boolean>;
  remove: (findingId: string, bindingId: string) => Promise<boolean>;
  reorder: (findingId: string, bindingIds: string[]) => Promise<boolean>;
  reset: () => void;
}

export const useFindingTrafficStore = create<FindingTrafficState>()((set, get) => {
  /**
   * 写操作统一出口:成功回填清单;409 → conflict 文案(含「冲突」)+ 自动刷新;其余 → mutateError。
   * versioned=true(PATCH/DELETE/PUT order)要求清单已加载到同一 finding——乐观锁需要当前 version;
   * bind 不带 version,允许在目标清单未加载时调用(如流量页直接关联到漏洞)。
   */
  const mutate = async (
    findingId: string,
    versioned: boolean,
    action: (version: number) => Promise<RawTraffic>,
  ): Promise<boolean> => {
    const appliesHere = get().findingId === findingId;
    if (versioned && !appliesHere) {
      set({ mutateError: "证据清单未加载或已切换,请刷新后重试" });
      return false;
    }
    set({ mutating: true, mutateError: null, conflict: null });
    try {
      const r = await action(appliesHere ? get().version : 0);
      const t = mapTraffic(r);
      // 目标清单未加载时只回执结果,不覆盖当前展示的其他 finding 清单
      if (appliesHere) set({ ...t, findingId, mutating: false });
      else set({ mutating: false });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // 乐观锁冲突:提示冲突并自动刷新,拿服务端最新 version/bindings
        set({ mutating: false, conflict: `版本冲突：${e.message}（已刷新最新证据清单）` });
        if (appliesHere) await get().load(findingId);
        return false;
      }
      set({ mutating: false, mutateError: e instanceof ApiError ? e.message : "操作失败" });
      return false;
    }
  };

  return {
    findingId: null,
    version: 0,
    reportVersion: 0,
    bindings: [],
    loading: false,
    error: null,
    mutating: false,
    mutateError: null,
    conflict: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    bodyLoading: null,

    load: async (findingId) => {
      set({ loading: true, error: null });
      try {
        const r = await api<RawTraffic>(trafficPath(findingId));
        set({ ...mapTraffic(r), findingId, loading: false });
      } catch (e) {
        set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
      }
    },

    clearDetail: () =>
      set({ detail: null, detailLoading: false, detailError: null, bodyLoading: null }),

    loadDetail: async (findingId, bindingId) => {
      set({ detailLoading: true, detailError: null, detail: null, bodyLoading: null });
      try {
        const r = await api<{ binding?: RawBinding; request?: RawPreview; response?: RawPreview }>(
          `${trafficPath(findingId)}/${encodeURIComponent(bindingId)}`,
        );
        if (!r.binding) throw new ApiError(500, "bad_payload", "详情缺少 binding");
        set({
          detail: {
            binding: mapBinding(r.binding),
            request: mapPreview(r.request ?? {}),
            response: mapPreview(r.response ?? {}),
          },
          detailLoading: false,
        });
      } catch (e) {
        set({
          detailLoading: false,
          detailError: e instanceof ApiError ? e.message : "加载失败",
          detail: null,
        });
      }
    },

    loadMoreBody: async (side) => {
      const d = get().detail;
      if (!d || get().bodyLoading) return;
      const cur = side === "request" ? d.request : d.response;
      // 已到末尾或二进制占位文本不再续拉
      if (!cur.truncated || cur.binary) return;
      set({ bodyLoading: side });
      try {
        const r = await api<RawPreview>(
          `${trafficPath(d.binding.findingId)}/${encodeURIComponent(d.binding.id)}/body?side=${side}&offset=${cur.nextOffset}`,
        );
        const next = mapPreview(r ?? {});
        const merged =
          side === "request"
            ? { ...d, request: { ...next, content: cur.content + next.content } }
            : { ...d, response: { ...next, content: cur.content + next.content } };
        // 仅当详情仍是同一条绑定(page 已切换时丢弃迟到的分页)
        if (get().detail?.binding.id === d.binding.id) set({ detail: merged, bodyLoading: null });
        else set({ bodyLoading: null });
      } catch {
        // 续拉失败静默:保留已加载内容,用户可再次滚动/点击重试
        set({ bodyLoading: null });
      }
    },

    bind: async (findingId, refs) =>
      // bind 不带 version:server 不校验绑定入口的乐观锁(version 仅用于编辑/排序/解绑)
      mutate(findingId, false, () =>
        api<RawTraffic>(trafficPath(findingId), {
          method: "POST",
          body: JSON.stringify({
            traffic_refs: refs.map((r) => ({ traffic_id: r.trafficId, role: r.role ?? "supporting", note: r.note ?? "" })),
          }),
        }),
      ),

    update: async (findingId, bindingId, patch) =>
      mutate(findingId, true, (version) =>
        api<RawTraffic>(`${trafficPath(findingId)}/${encodeURIComponent(bindingId)}`, {
          method: "PATCH",
          body: JSON.stringify({ version, ...patch }),
        }),
      ),

    remove: async (findingId, bindingId) =>
      mutate(findingId, true, (version) =>
        api<RawTraffic>(`${trafficPath(findingId)}/${encodeURIComponent(bindingId)}`, {
          method: "DELETE",
          body: JSON.stringify({ version }),
        }),
      ),

    reorder: async (findingId, bindingIds) =>
      mutate(findingId, true, (version) =>
        api<RawTraffic>(`${trafficPath(findingId)}/order`, {
          method: "PUT",
          body: JSON.stringify({ binding_ids: bindingIds, version }),
        }),
      ),

    reset: () =>
      set({
        findingId: null,
        version: 0,
        reportVersion: 0,
        bindings: [],
        loading: false,
        error: null,
        mutating: false,
        mutateError: null,
        conflict: null,
        detail: null,
        detailLoading: false,
        detailError: null,
        bodyLoading: null,
      }),
  };
});
