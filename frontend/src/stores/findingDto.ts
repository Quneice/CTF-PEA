// stores/findingDto.ts — findings 域 server DTO → 前端 VM 的形状与映射(供 useFindingsStore 消费)。
// snake_case → camelCase 一律在 mapXxx 完成,组件只消费 camelCase(Phase 2 惯例)。
// 契约来源:server/server.go 937-960 路由、server/findings_groups.go、server/finding_cases.go、
// db/findings.go(FindingFilter/FindingStats/FindingGroup)、db/finding_assets.go(FindingAssetNode/Tree)。

/** 漏洞关联资产(server FindingAssetDTO;列表/详情/任务发现页共用)。 */
export interface FindingAssetVm {
  id: string;
  type: string;
  label: string;
  ip: string;
  port: number;
}

export interface RawFindingAsset {
  id?: string | number;
  type?: string;
  label?: string;
  ip?: string;
  port?: number;
}

export function mapFindingAssets(raw?: RawFindingAsset[]): FindingAssetVm[] {
  return (raw ?? []).map((a) => ({
    id: strId(a.id),
    type: a.type ?? "",
    label: a.label ?? "",
    ip: a.ip ?? "",
    port: num(a.port),
  }));
}

/** 资产 → 目标提示:优先 IP:端口,没有 IP 时回退 label。去重保序。 */
export function findingAssetHints(assets?: FindingAssetVm[]): { value: string; title: string }[] {
  const out: { value: string; title: string }[] = [];
  for (const a of assets ?? []) {
    const ip = a.ip ? (a.port > 0 ? `${a.ip}:${a.port}` : a.ip) : "";
    const value = ip || a.label;
    if (!value || out.some((h) => h.value === value)) continue;
    out.push({ value, title: `${a.type || "资产"} · ${a.label || value}` });
  }
  return out;
}

export interface FindingRow {
  id: string;
  findingId: string;
  vulnclass: string;
  name: string;
  severity: string;
  status: string;
  summary: string;
  taskId: string;
  ts: string;
  /** 关联资产(含 IP/端口),用于列表展示漏洞→目标对应关系。 */
  assets?: FindingAssetVm[];
}

export interface RawFinding {
  id?: string;
  finding_id?: string;
  vulnclass?: string;
  name?: string;
  severity?: string;
  status?: string;
  summary?: string;
  task_id?: string;
  ts?: string;
  assets?: RawFindingAsset[];
}

export function mapFinding(f: RawFinding): FindingRow {
  return {
    id: f.id ?? "",
    findingId: f.finding_id ?? f.id ?? "",
    vulnclass: f.vulnclass ?? "",
    name: f.name || f.vulnclass || "未命名漏洞",
    severity: f.severity ?? "low",
    status: f.status ?? "pending",
    summary: f.summary ?? "",
    taskId: f.task_id ?? "",
    ts: f.ts ?? "",
    assets: mapFindingAssets(f.assets),
  };
}

/** 分组视图任务组(server db.FindingGroup,camel 化)。taskId="" = 未分组/任务已删。 */
export interface FindingGroupRow {
  taskId: string;
  taskName: string;
  taskDescription: string;
  taskStatus: string;
  taskStopReason: string;
  count: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  lastFoundAt: string;
}

export interface RawGroup {
  task_id?: number | string | null;
  task_name?: string;
  task_description?: string;
  task_status?: string;
  task_stop_reason?: string;
  count?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  last_found_at?: string;
}

export function mapGroup(g: RawGroup): FindingGroupRow {
  return {
    taskId: strId(g.task_id),
    taskName: g.task_name ?? "",
    taskDescription: g.task_description ?? "",
    taskStatus: g.task_status ?? "",
    taskStopReason: g.task_stop_reason ?? "",
    count: num(g.count),
    critical: num(g.critical),
    high: num(g.high),
    medium: num(g.medium),
    low: num(g.low),
    lastFoundAt: g.last_found_at ?? "",
  };
}

/** 资产树节点(server db.FindingAssetNode,camel 化)。 */
export interface FindingAssetNodeRow {
  key: string;
  parent: string;
  kind: string; // company|root_domain|subdomain|ip|service|app|endpoint|none
  label: string;
  assetId: string;
  companyId: string;
  self: number;
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  lastFoundAt: string;
}

export interface RawAssetNode {
  key?: string;
  parent?: string;
  kind?: string;
  label?: string;
  asset_id?: number | string;
  company_id?: number | string;
  self?: number;
  total?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  last_found_at?: string;
}

export function mapAssetNode(n: RawAssetNode): FindingAssetNodeRow {
  return {
    key: n.key ?? "",
    parent: n.parent ?? "",
    kind: n.kind ?? "none",
    label: n.label ?? "",
    assetId: strId(n.asset_id),
    companyId: strId(n.company_id),
    self: num(n.self),
    total: num(n.total),
    critical: num(n.critical),
    high: num(n.high),
    medium: num(n.medium),
    low: num(n.low),
    lastFoundAt: n.last_found_at ?? "",
  };
}

/** 统计条数据(server FilteredFindingStats,camel 化)。 */
export interface FindingStatsData {
  /** 去重后漏洞总数(distinct.total);distinct 缺失时为 null,展示回退 total */
  distinctTotal: number | null;
  total: number;
  pending: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  vulnclasses: string[];
  tasks: { id: string; name: string; description: string; count: number }[];
}

export interface RawStats {
  distinct?: { total?: number };
  total?: number;
  pending?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  vulnclasses?: string[];
  tasks?: { id?: number | string; name?: string; description?: string; count?: number }[];
}

export function mapStats(r: RawStats): FindingStatsData {
  return {
    distinctTotal: typeof r.distinct?.total === "number" ? r.distinct.total : null,
    total: num(r.total),
    pending: num(r.pending),
    critical: num(r.critical),
    high: num(r.high),
    medium: num(r.medium),
    low: num(r.low),
    vulnclasses: r.vulnclasses ?? [],
    tasks: (r.tasks ?? []).map((t) => ({
      id: strId(t.id),
      name: t.name ?? "",
      description: t.description ?? "",
      count: num(t.count),
    })),
  };
}

/** case 分组(整合后的漏洞簇,server db.FindingCase + 列表上下文,camel 化)。 */
export interface FindingCaseVm {
  id: string;
  title: string;
  reason: string;
  severity: string;
  count: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  version: number;
  reportVersion: number;
  active: boolean;
  taskName: string;
  taskDescription: string;
  lastFoundAt: string;
  assetCount: number;
  assets: { id: string; type: string; label: string }[];
}

export interface RawCase {
  id?: number | string;
  title?: string;
  reason?: string;
  severity?: string;
  count?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  version?: number;
  report_version?: number;
  active?: boolean;
}

/** finding-cases 一行:case 头(可空,空 = 未整合的单漏洞)+ 代表发现 + 匹配 id。 */
export interface FindingCaseRowVm {
  caseRow: FindingCaseVm | null;
  finding: FindingRow | null;
  matchedIds: string[];
}

export interface RawCaseRow {
  case?: RawCase | null;
  matched_ids?: (number | string)[];
  finding?: RawFinding | null;
  task_name?: string;
  task_description?: string;
  last_found_at?: string;
  asset_count?: number;
  assets?: { id?: number | string; type?: string; label?: string }[];
}

export function mapCaseRow(row: RawCaseRow): FindingCaseRowVm {
  const c = row.case ?? null;
  return {
    caseRow:
      c != null
        ? {
            id: strId(c.id),
            title: c.title ?? "",
            reason: c.reason ?? "",
            severity: c.severity ?? "",
            count: num(c.count),
            critical: num(c.critical),
            high: num(c.high),
            medium: num(c.medium),
            low: num(c.low),
            version: num(c.version),
            reportVersion: num(c.report_version),
            active: Boolean(c.active),
            taskName: row.task_name ?? "",
            taskDescription: row.task_description ?? "",
            lastFoundAt: row.last_found_at ?? "",
            assetCount: num(row.asset_count),
            assets: (row.assets ?? []).map((a) => ({
              id: strId(a.id),
              type: a.type ?? "",
              label: a.label ?? "",
            })),
          }
        : null,
    finding: row.finding ? mapFinding(row.finding) : null,
    matchedIds: (row.matched_ids ?? []).map((id) => strId(id)),
  };
}

export function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function strId(v: unknown): string {
  if (typeof v === "number") return String(v);
  return typeof v === "string" ? v : "";
}

/** 漏洞处置状态全量字典(server db.ValidFindingStatus;筛选下拉/行内编辑/文案映射单一来源)。 */
export const FINDING_STATUSES: { value: string; label: string }[] = [
  { value: "pending", label: "待处理" },
  { value: "in_progress", label: "处理中" },
  { value: "confirmed", label: "已确认" },
  { value: "resolved", label: "已解决" },
  { value: "fixed", label: "已修复" },
  { value: "false_positive", label: "误报" },
  { value: "ignored", label: "已忽略" },
  { value: "duplicate", label: "重复" },
  { value: "risk_accepted", label: "风险接受" },
];
