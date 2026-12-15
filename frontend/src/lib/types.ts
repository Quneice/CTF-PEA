// lib/types.ts — 桌面版领域类型集中地(Phase 2 基建,后续页面/store 统一从这里取型)。
// 字段名移植自上游 up:web/src/lib/types.ts(commit 6997a46),snake_case → camelCase;
// 只保留计划列出的领域与它们直接引用的子结构,未列出的上游类型不搬。
// 命名对照(上游 → 桌面):
//   Task → TaskSummary(列表行)/ TaskDetail(完整详情)
//   TaskNode / Edge → ExploreNode / ExploreEdge(字段 type → kind,与计划一致)
//   Agent → AgentProfile;MCPServer / MCPTool → McpServer / McpTool
//   SkillItem → SkillMeta;NotificationChannel / NotificationDelivery → NotifyChannel / Delivery
//   TaskSchedule → Schedule;ToolStat → CommandStats;LLMRecordItem → LlmRecord
//   TaskIntelligence → IntelligenceItem;Settings → SystemSettings
//   SideExchange → SideQuestion;Asset.type(上游 NewAssetType)→ Asset.kind(计划钦定)
//   InterceptApprovalRow → InterceptHistory;ChatMessage(Phase 1)→ Message(形状一致)

// ---- 任务域 ----

export type TaskStatus = "created" | "queued" | "running" | "paused" | "done" | "failed" | "timeout";
export type EngineMode = "exploring" | "paused" | "stalled" | "idle";

/** 按严重度分档的漏洞计数(上游 findings 内嵌结构)。 */
export interface FindingSeverity {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface TokenTotal {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface FindingDistinctStats {
  total: number;
  reports: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  unassessed: number;
}

export interface TaskReconnect {
  attempt: number;
  max: number;
  nextAt?: number;
  exhausted: boolean;
  lastError?: string;
}

/** 任务完整详情(up:Task 全字段)。 */
export interface TaskDetail {
  numericId?: number;
  distinctFindings?: FindingDistinctStats;
  id: string;
  remark?: string;
  workerCount?: number; // 0/缺省=用全局默认
  name?: string; // 空/缺省=未命名,展示回退到描述
  categoryId?: number;
  categoryName?: string;
  pinned?: boolean;
  pinnedAt?: string | null;
  description: string;
  goal: string;
  status: TaskStatus;
  noResultSeconds?: number;
  noResultMinFindings?: number;
  noResultMinSeverity?: "" | "low" | "medium" | "high" | "critical";
  stopReason?: string;
  createdAt: string;
  createdUnix?: number;
  completedAt?: string; // RFC3339;done/failed 才有
  completedUnix?: number;
  lastActivityUnix?: number;
  runSeconds?: number; // 后端计算的活跃运行秒数
  activeRunSeconds?: number; // 已完成的运行分段秒数
  runSegmentStartedUnix?: number; // 当前运行分段起点;非运行态为 0
  paused?: boolean;
  pauseReason?: string;
  reconnect?: TaskReconnect;
  queued?: boolean;
  active?: boolean;
  inFlight?: number;
  findings?: FindingSeverity;
  lastActivity?: string;
  stalled?: boolean;
  goalsTotal?: number;
  goalsMet?: number;
  engineMode?: EngineMode;
  tokens?: TokenTotal;
  llmProfileId?: number;
  llmProfileIds?: number[]; // 任务级故障转移链
  activeLlmProfileId?: number;
  llmFailoverState?: string;
  llmFailoverReason?: string;
  sourceTaskIds?: string[];
  archiveBlockedByTaskId?: string;
  companyIds?: number[];
  shareGlobalAssets?: boolean;
  coverageEnabled?: boolean;
}

/** 任务列表行(up:Task 的列表子集)。 */
export interface TaskSummary {
  id: string;
  name?: string;
  description: string;
  goal: string;
  status: TaskStatus;
  remark?: string;
  paused?: boolean;
  queued?: boolean;
  pinned?: boolean;
  categoryId?: number;
  categoryName?: string;
  createdAt: string;
  createdUnix?: number;
  completedUnix?: number;
  lastActivityUnix?: number;
  runSeconds?: number;
  activeRunSeconds?: number;
  runSegmentStartedUnix?: number;
  workerCount?: number;
  inFlight?: number;
  findings?: FindingSeverity;
  goalsTotal?: number;
  goalsMet?: number;
  engineMode?: EngineMode;
  stopReason?: string;
}

export interface TaskCategory {
  id: number;
  name: string;
  taskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskTemplate {
  id: number;
  name: string;
  description: string;
  goal: string;
  remark?: string;
  categoryId?: number | null; // 预设分类;null/缺省=无
  interceptRules?: AssetInterceptRuleInput[]; // 预设的任务级拦截/允许规则
  workerCount?: number; // 0/缺省=用全局默认
  createdAt: string;
  updatedAt: string;
}

export type TaskArchiveState =
  | "archive_queued"
  | "archiving"
  | "archive_failed"
  | "ready"
  | "restore_queued"
  | "restoring"
  | "restore_failed"
  | "delete_queued"
  | "deleting"
  | "delete_failed";

export interface TaskArchiveTokenStats {
  calls?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface TaskArchive {
  id: number;
  taskId: number;
  state: TaskArchiveState;
  phase: string;
  progress: number;
  error?: string;
  warnings?: string[];
  formatVersion: number;
  sha256?: string;
  originalSize: number;
  compressedSize: number;
  taskName: string;
  taskDescription: string;
  taskGoal: string;
  originalStatus: TaskStatus;
  categoryId?: number;
  categoryName?: string;
  sourceTaskIds: number[];
  remainingTimeoutSeconds: number;
  dataCounts: Record<string, number>;
  aggregateStats: {
    tokens?: TaskArchiveTokenStats;
    skills?: Record<string, number>;
    tools?: Record<string, number>;
    findings?: Record<string, number>;
  };
  archivedAt?: string;
  requestedAt: string;
  createdAt: string;
  updatedAt: string;
}

// ---- 漏洞域 ----

export type Severity = "critical" | "high" | "medium" | "low";

/** 漏洞处置状态:待处理/处理中/已确认/已处理/已修复/误报/忽略/重复/风险接受。 */
export type FindingStatus =
  | "pending"
  | "in_progress"
  | "confirmed"
  | "resolved"
  | "fixed"
  | "false_positive"
  | "ignored"
  | "duplicate"
  | "risk_accepted";

/** 漏洞绑定的资产(后端已预渲染 label)。 */
export interface FindingAsset {
  id: string;
  type: string;
  label: string;
}

export interface Finding {
  caseId?: string;
  trafficCount?: number;
  evidenceVersion?: number;
  reportEvidenceVersion?: number;
  reportStale?: boolean;
  id: string;
  findingId?: string; // 独立 findings 表行 id;任务内旧节点可能缺失
  vulnclass: string;
  name?: string; // 空时展示回退到 vulnclass
  severity: Severity;
  status: FindingStatus;
  summary: string;
  evidence: string;
  report?: string; // 详细报告(Markdown);仅详情接口返回
  reportConversationId?: number;
  intentId?: string;
  paramId?: string;
  taskId?: string;
  taskDescription?: string;
  sourceTaskId?: string;
  inherited?: boolean;
  assets?: FindingAsset[];
  ts: string;
}

export interface FindingCase {
  id: string;
  taskId: string | null;
  title: string;
  reason: string;
  severity: Severity | "";
  severityReason: string;
  report?: string;
  version: number;
  reportVersion: number;
  active: boolean;
  count: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  createdAt: string;
}

// ---- 资产域 ----

export type AssetKind = "root_domain" | "subdomain" | "ip" | "service" | "app" | "endpoint";

export interface AssetOpenPort {
  port: number;
  service?: string;
}

export interface Asset {
  kind: AssetKind; // 上游字段名 type,桌面版统一为 kind(计划钦定)
  id: number;
  companyId?: number;
  taskIds: number[];
  domain?: string;
  rootDomain?: string;
  ip?: string;
  cSegment?: string;
  port?: number;
  icp?: string;
  boundDomains?: string[];
  openPorts?: AssetOpenPort[];
  recordType?: string;
  recordValue?: string[] | string;
  bundleId?: string;
  appName?: string;
  category?: string;
  appDescription?: string;
  appIcp?: string;
  url?: string;
  serviceType?: string;
  serviceName?: string;
  faviconMmh3?: string;
  statusCode?: number;
  contentLength?: number;
  pageTitle?: string;
  technologies?: string[];
  auth?: Record<string, unknown>[];
  method?: string;
  params?: Record<string, unknown>[];
  extra?: Record<string, unknown>;
  lastSeen: string;
  taskSource?: string;
  taskSourceSummary?: string;
  taskSourceNodeId?: number;
  // 资产增强(2026-12-03 设计):结构化扩展字段/人工标注/来源批次
  os?: string;
  country?: string;
  city?: string;
  asn?: string;
  org?: string;
  banner?: string;
  note?: string;
  tags?: string[];
  importance?: "" | "high" | "medium" | "low";
  assetStatus?: "" | "alive" | "offline";
  sourceType?: string;
  sourceDetail?: Record<string, unknown>;
  batchId?: string;
  createdByBatch?: string;
  // 内网资产模型(2026-12-09 设计)
  segmentId?: number;
  segmentLabel?: string;
  segmentLayer?: string;
  viaPivotId?: number;
  pivotKind?: string;
  pivotStatus?: string;
  // 资产模型 v2 热查询投影(2026-12-10 设计)
  detailKind?: AssetDetailKind;
  onlineStatus?: AssetOnlineStatus;
  activityLevel?: AssetActivityLevel;
  activityScore?: number;
  primaryCategoryId?: number;
  networkPosition?: string;
  privilegeCount?: number;
  footholdCount?: number;
  accessPathCount?: number;
}

/** 资产模型 v2 明细类型(web_page/api 为归一化后的类型名)。 */
export type AssetDetailKind = "root_domain" | "subdomain" | "ip" | "service" | "web_page" | "api" | "app";
export type AssetOnlineStatus = "online" | "offline" | "unknown";
export type AssetActivityLevel = "high" | "medium" | "low" | "unknown";

/** 资产当前在线/活跃状态(GET /api/assets/{id}/status)。 */
export interface AssetStatus {
  assetId: number;
  onlineStatus: AssetOnlineStatus;
  activityLevel: AssetActivityLevel;
  activityScore: number;
  activityWindowDays: number;
  checkMethod?: string;
  responseTimeMs: number;
  consecutiveFailures: number;
  lastOnlineAt?: string;
  lastOfflineAt?: string;
  lastCheckedAt?: string;
  detail?: Record<string, unknown>;
}

/** 状态变更历史。 */
export interface AssetStatusEvent {
  id: number;
  assetId: number;
  eventType: string;
  oldValue?: Record<string, unknown>;
  newValue?: Record<string, unknown>;
  source?: string;
  checkedAt?: string;
  detail?: Record<string, unknown>;
}

export interface AssetCategory {
  id: number;
  companyId?: number;
  parentId?: number;
  code: string;
  name: string;
  categoryType: string;
  description?: string;
  sortOrder: number;
  enabled: boolean;
}

export interface AssetDNSRecord {
  id: number;
  assetId: number;
  recordType: string;
  value: string;
  priority: number;
  ttl: number;
  resolvedIpAssetId?: number;
  source?: string;
  isCurrent: boolean;
  firstSeen?: string;
  lastSeen?: string;
}

export interface AssetTLSCertificate {
  id: number;
  companyId?: number;
  sha256: string;
  subject: string;
  issuer: string;
  serial?: string;
  san?: string[];
  notBefore?: string;
  notAfter?: string;
  firstSeen?: string;
  lastSeen?: string;
}

export interface AccessPath {
  id: number;
  companyId?: number;
  taskId: number;
  parentPathId?: number;
  name: string;
  pathType: string;
  direction: string;
  entryAssetId?: number;
  entryZoneId: number;
  targetAssetId?: number;
  targetZoneId: number;
  sourceNetworkPosition: string;
  targetNetworkPosition: string;
  status: string;
  availability: string;
  lastVerifiedAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  failureReason?: string;
  successCount: number;
  failureCount: number;
  credentialId?: number;
  vulnerabilityId?: number;
  pivotId?: number;
  firstUsedAt?: string;
  lastUsedAt?: string;
  evidence?: Record<string, unknown>;
  notes?: string;
}

export interface AssetPrivilege {
  id: number;
  companyId?: number;
  taskId: number;
  credentialId?: number;
  assetId?: number;
  targetScope: string;
  domainName?: string;
  account: string;
  privilegeLevel: string;
  accessMethod?: string;
  obtainedViaFindingId?: number;
  obtainedViaAccessPathId?: number;
  status: string;
  obtainedAt?: string;
  lastVerifiedAt?: string;
  expiresAt?: string;
  evidence?: Record<string, unknown>;
  notes?: string;
}

export interface AssetFoothold {
  id: number;
  companyId?: number;
  taskId: number;
  privilegeId?: number;
  assetId?: number;
  mechanism: string;
  name?: string;
  location?: string;
  payloadRef?: string;
  payloadSha256?: string;
  details?: Record<string, unknown>;
  status: string;
  installedAt?: string;
  lastCheckinAt?: string;
  removedAt?: string;
  cleanupSteps?: string;
  evidence?: Record<string, unknown>;
  notes?: string;
}

export interface AttackStep {
  id: number;
  companyId?: number;
  taskId: number;
  stepNo: number;
  stepType: string;
  title: string;
  description?: string;
  sourceAssetId?: number;
  targetAssetId?: number;
  findingId?: number;
  accessPathId?: number;
  credentialId?: number;
  privilegeId?: number;
  footholdId?: number;
  occurredAt?: string;
  evidence?: Record<string, unknown>;
}

export interface AssetIntelItem {
  id: number;
  companyId?: number;
  taskId?: number;
  intelType: string;
  title: string;
  value: string;
  normalizedValue?: string;
  attributes?: Record<string, unknown>;
  source?: string;
  sourceUrl?: string;
  confidence: number;
  sensitivity: string;
  relatedAssetId?: number;
  status: string;
  collectedAt?: string;
  sources?: string[];
}

export interface AssetRelation {
  id: number;
  companyId?: number;
  srcAssetId: number;
  dstAssetId: number;
  relationType: string;
  confidence: number;
  source?: string;
  metadata?: Record<string, unknown>;
  isCurrent: boolean;
}

export interface AssetCredential {
  id: number;
  companyId?: number;
  firstTaskId?: number;
  credentialType: string;
  account: string;
  domain: string;
  secretValue: string;
  secretExtra?: Record<string, unknown>;
  storageMode: string;
  targetAssetId?: number;
  source?: string;
  sourceAssetId?: number;
  status: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  lastVerifiedAt?: string;
  notes?: string;
}

export interface AssetDetails {
  rootDomain?: Record<string, unknown>;
  subdomain?: Record<string, unknown>;
  ip?: Record<string, unknown>;
  service?: Record<string, unknown>;
  webPage?: Record<string, unknown>;
  api?: Record<string, unknown>;
  app?: Record<string, unknown>;
}

export interface Asset360 {
  asset: Asset;
  details: AssetDetails;
  status?: AssetStatus;
  categories: AssetCategory[];
  dns: AssetDNSRecord[];
  tls: AssetTLSCertificate[];
  accessPaths: AccessPath[];
  privileges: AssetPrivilege[];
  footholds: AssetFoothold[];
  intel: AssetIntelItem[];
  attackSteps: AttackStep[];
  relations: AssetRelation[];
}

/** 网络空间搜索引擎归一化记录(server assetimport.EngineRecord,JSON 已是小写)。 */
export interface EngineRecord {
  engine: string;
  ip?: string;
  port?: number;
  protocol?: string;
  domain?: string;
  rootDomain?: string;
  url?: string;
  title?: string;
  server?: string;
  banner?: string;
  os?: string;
  country?: string;
  city?: string;
  asn?: string;
  org?: string;
  icp?: string;
  technologies?: string[];
  favicon?: string;
  statusCode?: number;
  extra?: Record<string, unknown>;
  firstSeen?: string;
  lastSeen?: string;
  /** 预览标记:库内已存在 */
  preexisting?: boolean;
}

export interface DetectedFormat {
  engine: string;
  container: string;
}

export interface ImportBatch {
  id: number;
  batchKey: string;
  name: string;
  sourceType: string;
  engine?: string;
  query?: string;
  fileName?: string;
  totalFetched: number;
  imported: number;
  updated: number;
  failed: number;
  createdAt: string;
}

/** 人工标注 PATCH 语义:null = 不改,空串 = 清除。 */
export interface AssetAnnotationPatch {
  note?: string | null;
  tags?: string[] | null;
  importance?: "" | "high" | "medium" | "low" | null;
  assetStatus?: "" | "alive" | "offline" | null;
}

/** 资产库树节点(GET /api/assets/tree)。 */
export interface AssetTreeNode {
  key: string;
  parent?: string;
  /** segment 是后端合成的「内网」下拉节点(无 asset_id),挂在跳板入口资产下。 */
  kind: AssetKind | "company" | "segment";
  label: string;
  assetId?: number;
  companyId?: number;
  assetStatus?: string;
  lastSeen?: string;
  segmentId?: number;
  segmentLabel?: string;
  segmentLayer?: string;
  viaPivotId?: number;
  pivotKind?: string;
  pivotStatus?: string;
  detailKind?: AssetDetailKind;
  onlineStatus?: AssetOnlineStatus;
  activityLevel?: AssetActivityLevel;
  activityScore?: number;
  networkPosition?: string;
  primaryCategoryId?: number;
  categoryName?: string;
  privilegeCount?: number;
  footholdCount?: number;
  accessPathCount?: number;
  /** 最强有效权限摘要,如 root@root · ssh(定时任务 RCE) */
  privilegeSummary?: string;
  summary?: string;
  services?: number;
  endpoints?: number;
  /** 节点及其子树上仍有效的漏洞数(按 finding 去重)。 */
  findings?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  /** 当前筛选命中的资产;上下文祖先/结构性后代为 false。 */
  matched?: boolean;
}

/** 网络分段下拉选项(GET /api/network/options)。 */
export interface NetworkSegmentOption {
  id: number;
  label: string;
  cidr: string;
  layer: string;
}

/** 跳板下拉选项(GET /api/network/options)。 */
export interface NetworkPivotOption {
  id: number;
  kind: string;
  status: string;
  targetCidr?: string;
  remoteHost?: string;
  proxyUrl?: string;
}

/** 资产批量探活任务(POST/GET /api/assets/probe)。 */
export interface AssetProbeJob {
  id: string;
  state: "running" | "done" | "error";
  total: number;
  done: number;
  alive: number;
  offline: number;
  errors: number;
  startedAt: string;
  finishedAt?: string;
  lastError?: string;
}

/** 资产计数(资产库/dashboard 顶部统计;键为 AssetKind,兼容未知键)。 */
export type AssetCounts = Partial<Record<AssetKind, number>> & Record<string, number>;

export type CompanyScopeKind = "domain" | "ip" | "cidr" | "icp" | "keyword";

/** 企业资产范围规则的一条(归属唯一真值来源;上游 ScopeRow)。 */
export interface ScopeRow {
  id: number;
  companyId: number;
  kind: CompanyScopeKind;
  domain?: string; // kind=domain 时有值
  net?: string; // kind=ip|cidr 时有值
  value?: string; // kind=icp|keyword 时可能由后端直接返回
  raw: string; // 原始用户输入,用于显示和回填
  reason?: string;
}

/** 企业:type=company 的资产节点 + 图标 + 资产计数 + 范围规则。 */
export interface Company {
  id: number;
  name: string;
  logo?: string; // 远程图标 URL;空则前端用名称首字母
  assetCount: number;
  scope?: ScopeRow[];
}

// ---- 探索链路(单任务图/播报板) ----

export type ExploreKind = "task" | "begin" | "goal" | "intent" | "fact" | "finding" | "hint" | "digest";
export type ExploreRel = "spawns" | "derived_from" | "yields" | "proves" | "covers";

export interface ExploreNode {
  id: string;
  kind: ExploreKind; // 上游字段名 type,桌面版统一为 kind(计划钦定)
  payload?: string;
  priority: number; // 0..10
  state: string; // GoalState | IntentState | FindingState | HintState
  origin: string;
  ts: string;
  sourceTaskId?: string;
  inherited?: boolean;
  deleteReason?: string;
}

export interface ExploreEdge {
  src: string;
  dst: string;
  rel: ExploreRel;
}

// ---- 资产覆盖图 ----

export interface CoverageGraphNode {
  key: string;
  kind:
    | "company"
    | "root_domain"
    | "subdomain"
    | "ip"
    | "service"
    | "app"
    | "endpoint"
    | "segment"
    | "pivot";
  label: string;
  tested: boolean;
  inScope: boolean;
  assetId?: number;
  companyId?: number;
  domain?: string;
  rootDomain?: string;
  ip?: string;
  url?: string;
  port?: number;
  serviceType?: string;
  appName?: string;
  pageTitle?: string;
  statusCode?: number;
  zone?: "internet" | "boundary" | "internal";
  zoneReason?: string;
  // 内网资产模型
  segmentId?: number;
  segmentLayer?: string;
  segmentLabel?: string;
  viaPivotId?: number;
  pivotKind?: string;
  pivotStatus?: string;
  accessKind?: string;
  accessPrivilege?: string;
  detailKind?: string;
  onlineStatus?: AssetOnlineStatus;
  activityLevel?: AssetActivityLevel;
  networkPosition?: string;
}

export interface CoverageGraphEdge {
  src: string;
  dst: string;
  /** 非空表示可达/信任边（reaches/via/trusts），否则是包含边。 */
  rel?: string;
}

// ---- 活动/会话 ----

export type ActivityKind =
  | "tool_use"
  | "tool_result"
  | "text"
  /** 流式渲染的部分文本:running 时可见,完成后由 result/text 行承载全文 */
  | "text_partial"
  | "thinking"
  | "result"
  | "user"
  | "intent"
  | "round"
  | "usage"
  | "llm_switch"
  | "llm_failover"
  | "intercept_request";

export interface ChatAttachment {
  name: string;
  path: string;
  size: number;
  abs?: string; // scope=staging 暂存上传时返回
}

export interface Activity {
  seq: number;
  intentId?: string;
  worker: string; // planner | mainagent | work#1 ...
  ts: string;
  kind: ActivityKind;
  tool?: string;
  toolUseId?: string;
  isError?: boolean;
  summary: string;
  detail?: string;
  metadata?: Record<string, unknown>;
  sourceTaskId?: string;
  inherited?: boolean;
  mainSeg?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** 对话里的一条消息(与 Phase 1 ChatMessage 形状一致,chat/任务会话通用)。 */
export interface Message {
  seq: number;
  role: "user" | "assistant";
  kind: string;
  tool: string;
  summary: string;
  detail: string;
  isError: boolean;
  ts: string;
}

export interface Conversation {
  id: number;
  running?: boolean; // 列表接口返回的实时状态
  agentKey: string;
  title: string;
  /** 绑定的探索任务 id;绑定后 record_fact 等任务域工具可用 */
  taskId?: number;
  llmProfileId?: number;
  pinned?: boolean;
  pinnedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---- 侧问(旁路问题) ----

export interface SideQuestionModel {
  model: string;
  name: string;
  format: string;
  profileId: number;
}

export interface SideQuestion {
  id: string;
  ordinal: number;
  clientRequestId: string;
  question: string;
  answer: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  error?: string;
  model: SideQuestionModel;
  snapshotAt: string;
  createdAt: string;
  sequence: number;
  context?: {
    phase?: "preparing" | "summarizing_history" | "compressing_snapshot" | "retrying" | "answering";
    recentExchanges: number;
    historySummarized: boolean;
    snapshotSummarized: boolean;
    estimatedInputTokens?: number;
    inputBudget?: number;
    outputTokens?: number;
    overflowRetried?: boolean;
  };
}

// ---- 流量域 ----

export interface TrafficExchange {
  id: string;
  ts: string;
  host: string;
  method: string;
  url: string;
  status: number;
  contentType: string;
  respLen: number;
}

/** 流量列表响应(分页 + 过滤总数)。 */
export interface TrafficResp {
  enabled: boolean;
  proxy?: string;
  count?: number; // 全局总数(未过滤)
  total?: number; // 当前过滤命中的行数(分页用)
  page?: number;
  size?: number;
  exchanges?: TrafficExchange[];
}

/** 单条 exchange 的原始请求/响应(选中行后懒加载)。 */
export interface TrafficDetail {
  req: string;
  resp: string;
}

/** 流量统计:协议切片(http/https)。 */
export interface TrafficStatsProtocol {
  name: string;
  requests: number;
  bytes: number;
}

/** 流量统计:HTTP 方法切片。 */
export interface TrafficStatsMethod {
  name: string;
  requests: number;
}

/** 流量统计:单个目标地址(host,裸 IP/域名)的聚合。 */
export interface TrafficStatsAddress {
  host: string;
  requests: number;
  bytes: number;
  endpoints: number;
  lastTs: number;
}

/**
 * GET /api/traffic/stats 的聚合结果。
 * bytes 为请求+响应正文字节;requests 为 HTTP 请求数(非链路层包数);
 * endpoints 为 host + 归一化路径模板去重数。
 */
export interface TrafficStats {
  enabled: boolean;
  proxy: string;
  count: number;
  hosts: number;
  endpoints: number;
  firstTs: number;
  lastTs: number;
  durationSeconds: number;
  reqBytes: number;
  respBytes: number;
  totalBytes: number;
  protocols: TrafficStatsProtocol[];
  methods: TrafficStatsMethod[];
  addresses: TrafficStatsAddress[];
  addressTotal: number;
}

export type TrafficEvidenceRole = "baseline" | "proof" | "verification" | "supporting";

export interface TrafficEvidenceSnapshot {
  id: string;
  sourceTrafficId: string;
  capturedAt: number;
  url: string;
  method: string;
  status: number;
  contentType: string;
  reqHead?: string;
  respHead?: string;
  reqHash: string;
  respHash: string;
  reqLen: number;
  respLen: number;
}

export interface FindingTrafficBinding {
  id: string;
  findingId: string;
  snapshotId: string;
  role: TrafficEvidenceRole;
  note: string;
  position: number;
  createdAt: string;
  snapshot: TrafficEvidenceSnapshot;
}

// ---- 拦截/审批 ----

export interface InterceptPending {
  decisionSource?: "rule" | "model" | "manual" | "unknown" | "";
  id: number;
  ruleId?: number;
  conversationId?: number;
  taskId?: string;
  agentName: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: "pending" | "allowed" | "denied" | "timeout";
  reason: string; // 规则 message 或模型判定理由(模型判定带 [模型] 前缀)
  decidedAt?: string;
  createdAt: string;
}

/** 审批历史行:InterceptPending + 会话/规则上下文(上游 InterceptApprovalRow)。 */
export interface InterceptHistory extends InterceptPending {
  convTitle: string; // 无关联会话为 ""
  convAgentKey: string; // 无关联会话为 ""
  ruleName: string; // 规则已删为 ""
}

export interface InterceptExecution {
  conversationId: number | null;
  taskId: string | null;
  session: string;
  seq: number;
  items: Activity[];
}

/** 审批时留存的会话背景条目(server InterceptContextEntry,Task 12 补录)。 */
export interface InterceptContextEntry {
  kind: string;
  tool?: string;
  toolUseId?: string;
  text: string;
  isError?: boolean;
  truncated?: boolean;
}

/**
 * 审批审查快照(server InterceptAudit,Task 12 补录)。
 * modelInput(模型兜底审查的完整输入)形状随版本演进,详情面板按原始 JSON 展示,不展开结构。
 */
export interface InterceptAudit {
  runId?: string;
  toolUseId?: string;
  correlation: "exact" | "ambiguous" | "unavailable";
  inputDigest: string;
  userMessage: string;
  userTruncated?: boolean;
  context: InterceptContextEntry[] | null;
  contextTruncated?: boolean;
  capturedAt: string;
  modelFallback?: boolean;
  modelInput?: Record<string, unknown>;
  modelInputDigest?: string;
  initialAction: "allow" | "ask" | "deny";
  initialReason: string;
  effectiveAction?: "allow" | "deny";
  decisionReason?: string;
  ruleName?: string;
  configDigest?: string;
  profileId?: number;
  executionStatus: "not_started" | "not_executed" | "awaiting_result" | "succeeded" | "failed" | "unknown";
  output?: string;
  outputTruncated?: boolean;
  executionEndedAt?: string;
}

/** 审批详情:历史行 + 审查快照(GET /intercept/history/{id},Task 12 补录)。 */
export interface InterceptDetail extends InterceptHistory {
  audit: InterceptAudit | null;
}

// ---- 任务级拦截/允许规则(任务模板引用) ----

export type AssetInterceptKind =
  | "exact_domain"
  | "exact_ip"
  | "exact_url"
  | "fuzzy_domain"
  | "fuzzy_ip"
  | "fuzzy_url"
  | "cidr";

export type AssetInterceptAction = "block" | "allow";

export interface AssetInterceptRuleInput {
  action: AssetInterceptAction;
  kind: AssetInterceptKind;
  pattern: string;
  note: string;
  enabled: boolean;
}

// ---- Agent / MCP / 技能 / 工具 ----

export interface AgentProfile {
  id: string;
  key: string; // 内置 goals/planner/mainagent/worker;自定义为用户 key
  name: string;
  description?: string;
  role: string;
  builtin: boolean;
  enabled: boolean;
  llmProfileId?: number | null; // null/缺省=跟随任务/会话/全局
  maxTurns?: number; // 0=无限制
  runSeconds?: number; // worker 单次墙钟上限(秒);0=无限制
  webSearch?: boolean;
  interactiveShell?: boolean;
  triggerRunMode?: "serial" | "parallel";
  triggerMergeMode?: "by_task" | "all" | "none";
  triggerMaxParallel?: number; // 0=不限
  mcpCount?: number;
  skillCount?: number;
  toolCount?: number;
}

export interface AgentTrigger {
  id: number;
  agentKey: string;
  enabled: boolean;
  intervalSec: number; // 定时:每 N 秒(0=不定时)
  onFinding: boolean;
  onGoalMet: boolean;
  onTaskTimeout: boolean;
  onToolCall: boolean;
  onTaskCreate: boolean;
  intervalMessage: string;
  findingMessage: string;
  goalMessage: string;
  taskTimeoutMessage: string;
  toolCallMessage: string;
  taskCreateMessage: string;
  toolNames: string[]; // on_tool_call 选中的工具 key
  lastFire?: string;
}

export interface McpServer {
  id: number;
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  enabled: boolean;
  insecure?: boolean; // http:跳过 TLS 证书校验
  /** 该服务器只暴露这些 raw 工具名；空/缺省=全部工具。 */
  toolFilter?: string[];
  tools?: string[]; // mcp_tools_cache 名称列表(计数用)
}

export interface McpTool {
  name: string;
  description: string;
}

/** 技能元数据(fields 对齐 agentskills.io 规范;上游 SkillItem)。 */
export interface SkillMeta {
  name: string; // 唯一键=目录名
  description?: string;
  license?: string;
  compatibility?: string;
  mcps?: string[]; // 加载后解锁的 MCP server 名
  phases?: string[]; // 所属阶段(recon/vuln_test/.../shared);空=未分类
  files: string[]; // 技能目录内文件
  calls: number;
  tasks: number; // 加载过它的任务数
  usageAgents: string[];
  lastUsed?: string;
}

/** 技能文件读/写载荷(/skills/{name}/files/{path})。 */
export interface SkillFile {
  path: string;
  content: string;
}

// ---- 通知 ----

export interface NotificationFilter {
  minSeverity?: string; // "" | low | medium | high | critical
  taskIds?: number[]; // 空=不限
  assetIds?: number[]; // 空=不限
  vulnclassInclude?: string[]; // 空=全收;子串命中任一即包含
  vulnclassExclude?: string[]; // 排除优先于包含
  onStatusChange?: boolean;
}

export interface NotifyChannel {
  id: number;
  name: string;
  kind: string;
  enabled: boolean;
  mode: "realtime" | "digest";
  config: Record<string, unknown>; // 凭据字段读取时被替换成掩码,原样回传=不改
  filter: NotificationFilter;
  ratePerMin: number;
  createdAt: string;
  updatedAt: string;
  secretKeys: string[]; // 后端按渠道类型给出,前端据此渲染密码框
}

/** 一条投递记录(投递历史与失败重发)。 */
export interface Delivery {
  id: number;
  findingId: string;
  eventKind: string; // finding_created | finding_status_changed
  channelId: number;
  channelName: string;
  channelKind: string;
  state: "pending" | "sending" | "sent" | "failed" | "skipped";
  attempts: number;
  lastError: string;
  batchId?: number;
  createdAt: string;
  sentAt?: string;
  nextAttemptAt: string;
  title: string;
  severity: string;
}

// ---- 计划任务 ----

export interface ScheduleHistoryEntry {
  id: number;
  taskId?: number;
  action: string;
  success: boolean;
  message: string;
  createdAt: string;
}

export interface Schedule {
  id: number;
  name: string;
  remark?: string;
  enabled: boolean;
  timezoneMode: "beijing" | "system";
  timezone?: string;
  scheduleType: "once" | "weekly";
  runDate?: string;
  endDate?: string;
  weekdays: number[];
  startTime: string;
  endTime?: string;
  startImmediately: boolean;
  status: "waiting" | "running" | "outside" | "completed" | "error" | "paused";
  lastWindowKey?: string;
  lastTransitionAt?: string;
  lastError?: string;
  nextStart?: string;
  nextEnd?: string;
  runCount?: number;
  lastRunAt?: string;
  taskIds: number[];
  history?: ScheduleHistoryEntry[];
}

// ---- 工具执行记录 / LLM 录制 ----

export interface CommandRecord {
  id: number;
  explorationId: number;
  worker: string;
  tool: string;
  command: string; // 原始工具输入(JSON)
  output: string;
  isError: boolean;
  createdAt: string;
}

/** 单个工具的调用统计(/commands/stats)。 */
export interface CommandStats {
  tool: string;
  total: number;
  errors: number;
}

export interface LlmRecord {
  id: number;
  ts: string;
  model: string;
  profileName: string;
  sessionId: string;
  taskId: string;
  worker: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  status: string;
  error?: string;
}

export interface LlmRecordDetail extends LlmRecord {
  requestBody: string;
  responseBody: string;
  rawRequest?: string; // provider 实际收发的 HTTP 原文;旧记录为空
  rawResponse?: string;
}

// ---- 资产同步(ScopeSentry 数据源) ----

/** GET /sync/scopesentry/status → 数据源行状态(mcp_servers 中名为 ScopeSentry 的行)。 */
export interface SyncStatus {
  exists: boolean;
  configured: boolean; // url + api key 均已填
  enabled: boolean;
  reachable: boolean; // 配置且启用时的轻量连通探测
  url?: string;
  tools: string[];
}

/** GET /sync/scopesentry/projects 的行(id 为 MongoDB ObjectID,作 filter.project)。 */
export interface SSProject {
  id: string;
  name: string;
  logo?: string;
  assetCount?: number; // server 字段 AssetCount
  tag?: string;
}

/** GET /sync/scopesentry/tasks 的行(name 作 filter.task)。 */
export interface SSTask {
  id: string;
  name: string;
  status?: number;
  progress?: number; // 0-100
  creatTime?: string;
  endTime?: string;
}

/** POST /sync/scopesentry/sync 的结果。 */
export interface SyncResult {
  synced: Record<string, number>; // subdomain | app | service | ip → 条数
  companies: string[];
  warnings: string[];
  errors: string[];
}

// ---- 工作空间 ----

export interface WorkspaceEntry {
  name: string;
  path: string; // workspace 相对路径,正斜杠
  dir: boolean;
  size: number;
  mtime: number; // unix 毫秒
}

export interface WorkspaceListing {
  path: string;
  entries: WorkspaceEntry[];
}

export interface WorkspaceFile {
  path: string;
  size: number;
  binary: boolean;
  tooLarge?: boolean;
  content?: string;
}

// ---- 任务情报 ----

export type IntelligenceKind = "credential" | "lead" | "sensitive_data";

export interface CredentialAccount {
  label?: string;
  username?: string;
  password?: string;
  token?: string;
  cookie?: string;
  endpoint?: string;
  protocol?: string;
}

export interface CredentialTraffic {
  id: string;
  url: string;
  method: string;
  status: number;
  side: string;
  excerpt: string;
  accounts: number[];
}

export interface CredentialAnalysis {
  state: "queued" | "processing" | "ready" | "error";
  method?: "rules" | "agent";
  accounts: CredentialAccount[] | null;
  traffic: CredentialTraffic[] | null;
  trafficState: string;
  trafficNote?: string;
  note?: string;
  error?: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  processedAt?: string;
}

export interface IntelligenceItem {
  id: number;
  taskId: number;
  nodeId?: number;
  kind: IntelligenceKind;
  title: string;
  content: string;
  evidence: string;
  confidence: "observed" | "inferred";
  status: string;
  assetIds: number[];
  worker: string;
  createdAt: string;
  updatedAt: string;
  inherited: boolean;
  sourceSession?: string;
  credentials?: CredentialAnalysis; // kind=credential 时的解析载荷
}

// ---- 系统设置 ----

export interface ProxyPoolEntry {
  id: string;
  url: string;
  name?: string;
  remark?: string;
  enabled: boolean;
  egressIp?: string;
  latencyMs?: number;
  lastError?: string;
  lastCheckedAt?: string;
  consecutiveFailures: number;
  health: string; // healthy | unhealthy-cooling | disabled | ...
}

export interface ProxySwitchLog {
  at: string;
  from: string;
  to: string;
  reason: string;
}

export interface WorkerPool {
  profileId: string;
  workers: number;
}

export interface SystemSettings {
  trafficCapture: boolean;
  browserScreenshotEnabled?: boolean;
  browserScreenshotTimestampEnabled?: boolean;
  opsecEnabled?: boolean;
  credentialAgentEnabled: boolean;
  credentialTrafficBinding: boolean;
  taskIntelligenceEnabled: boolean;
  taskAutoTitleEnabled: boolean;
  chatAutoTitleEnabled: boolean;
  agentTrafficBinding: boolean;
  llmRecord: boolean;
  webSearchEnabled: boolean;
  webSearchBackend: string; // "ddgs" | "brave-free" | "tavily" | "deepseek"
  braveKeySet: boolean;
  tavilyKeySet: boolean;
  deepseekSearchKeySet: boolean;
  // 只写:仅在 PUT 时发送以设置/清除 key
  braveSearchApiKey?: string;
  tavilySearchApiKey?: string;
  deepseekSearchApiKey?: string;
  webSearchProxy?: string; // 搜索端点独立出口代理;空=直连
  globalProxy?: string; // 全局出口代理;空=直连
  proxyPool?: ProxyPoolEntry[];
  proxyPoolActiveId?: string;
  proxyPoolSwitchLog?: ProxySwitchLog[];
  proxyRotateTimedEnabled?: boolean;
  proxyRotateIntervalSeconds?: number;
  proxyRotateOnFailure?: boolean;
  proxyRotateStrategy?: "sequential" | "random";
  proxyHealthFailThreshold?: number;
  proxyHealthCooldownSeconds?: number;
  proxyHealthCheckIntervalSeconds?: number;
  proxyReconnectMaxAttempts?: number;
  proxyReconnectIntervalSeconds?: number;
  showEgressIp?: boolean;
  egressProbeUrl?: string;
  pythonInterpreter?: string;
  workers?: number;
  workerPools: WorkerPool[];
  taskConcurrencyEnabled?: boolean;
  taskConcurrencyLimit?: number;
  llmPoolEnabled?: boolean;
  llmPoolBindFallback?: boolean;
  constraintsInjectPlanner?: boolean;
  constraintsInjectWorker?: boolean;
  noaCompaction?: boolean;
  notifyEnabled?: boolean;
  notifyPublicBaseUrl?: string;
  notifyDigestIntervalMin?: number;
}

export interface TunRulesSummary {
  exempt_proxy_endpoints: number;
  exempt_local_proxy_procs: number;
  exempt_llm_hosts: number;
}

export interface TunStatus {
  supported: boolean;
  enabled: boolean;
  state: "disabled" | "enabling" | "active" | "error" | "unsupported" | string;
  error_code?: string;
  error?: string;
  mihomo_path?: string;
  mihomo_configured_path?: string;
  mihomo_version?: string;
  wintun_ok: boolean;
  helper_pid?: number;
  mihomo_pid?: number;
  dns_addr?: string;
  upstream_proxy?: string;
  rules_summary: TunRulesSummary;
  since?: string;
}
