# 侦察工作台与 AI 情报复用 实现计划

**Goal:** 手动侦察结果按目标沉淀进主库，工作台页统一执行 6 个侦察工具，AI 任务自动注入匹配的侦察摘要并可按需查询。

**Architecture:** server 后台轮询 sidecar `GET /api/jobs` 增量同步成功 job → 归一化进新表 `recon_records`；agent 侧经包级回调在 `deferredSystem` 前追加 `<recon-context>` 段（scope 用现有 `TaskScopeChecker.Check` 过滤），并新增原生工具 `get_recon_results`；前端新 `/recon` 工作台复用现有面板 registry。

**Tech Stack:** Go (server/agent/db 三层，SQLite schema.sql 幂等 Exec)，React + zustand + vitest。

**Spec:** `docs/superpowers/specs/2026-12-02-recon-workbench-design.md`

## Global Constraints

- 不改 `internal/pentesttools`（sidecar）任何代码。
- 提示词情报块必须代码追加，不改 agent_prompts DB 模板（老库不重播种，`missingkey=error`）。
- 情报块 session-fixed（同任务内字节稳定，不放进运行时钟），处于 `deferredSystem` 缓存边界内。
- 注入内容只含侦察事实；不含 token-admin、SSH 凭据等敏感字段。
- 同步器/工作台故障不得影响任务创建与运行（sidecar 不可达静默退避）。
- 上限值：summary 行 cap 500（指纹 cap 100）、stdout 尾部 8KB、注入块 4096 字节、`get_recon_results` limit≤100、records List limit≤200。
- 白名单 6 工具：`pentest.scan.dir-enum`、`pentest.scan.port-scan`、`pentest.scan.web-fingerprint`、`pentest.scan.subdomain-enum`、`pentest.scan.jsfinder`、`web.http_headers`。
- 每任务结束跑对应测试并 commit（消息末尾带 `Co-Authored-By: Claude Code <noreply@anthropic.com>`）。

## Review Focus

1. **注入块缓存不稳定**：块内出现每次渲染变化的时钟 → Task 5 测试断言同输入两次渲染字节一致。
2. **scope 后缀误匹配**（`notexample.com` 命中 `example.com`）：Task 5 测试用诱饵 target 断言被过滤（依赖现有 `TaskScopeChecker` 后缀边界语义）。
3. **同步重复/漏单**：同一 job 同步两次仍单行；limit=1000 截断边界的老 job 不重复入库 → Task 3 测试。
4. **大结果膨胀**：1000 行 rows 样本归一化后 ≤500 行；超 4KB 注入块有截断标记 → Task 2 / Task 5 测试。
5. **sidecar 停机**：nil client 不启动循环、连接拒绝不退出循环 → Task 3 测试。

---

### Task 1: recon_records 表 + db.ReconStore

**Files:**
- Modify: `db/schema.sql`（追加 §：放在 assets 区块之后）
- Create: `db/recon.go`
- Test: `db/recon_test.go`

**Interfaces:**
- Consumes: 无（最底层）。
- Produces:
  - `type ReconRecord struct { ID int64; JobID, ToolID, Target, RootDomain string; Params, Summary map[string]any; StdoutTail string; JobCreatedAt, IngestedAt string }`（JSON tag 全 snake_case）
  - `type ReconTarget struct { Target, RootDomain string; Tools int; LastSeen string }`
  - `func (d *DB) Recon() *ReconStore`、`func (s *AssetStore) Recon() *ReconStore`
  - `func (s *ReconStore) Upsert(rec *ReconRecord) error`（`ON CONFLICT(job_id) DO UPDATE` 全字段覆盖）
  - `func (s *ReconStore) HasJobID(jobID string) (bool, error)`
  - `func (s *ReconStore) List(target, toolID string, limit int) ([]ReconRecord, error)`（按 `job_created_at` 倒序；空参数不过滤；limit≤200）
  - `func (s *ReconStore) DistinctTargets() ([]ReconTarget, error)`（GROUP BY target：`COUNT(DISTINCT tool_id) tools`、`MAX(job_created_at) last_seen`，倒序）
  - `func (s *ReconStore) Delete(jobID string) error`

- [ ] **Step 1: 写失败测试** `db/recon_test.go`：复用现有 db 测试建库模式（参考 `db/task_scope_test.go` 的 `db.Open` 内存库用法）。断言：Upsert→List 往返字段一致；同 JobID 二次 Upsert 仍 1 行且 Summary 更新；DistinctTargets 的 Tools/LastSeen 聚合正确；target/toolID 过滤；Delete 生效。
- [ ] **Step 2: 跑失败** `go test ./db -run TestRecon` → 编译错误/表不存在。
- [ ] **Step 3: 实现** schema.sql DDL（见设计 §8，`params_json/summary_json TEXT NOT NULL DEFAULT '{}'`、`root_domain TEXT`、`job_created_at TEXT`）+ `db/recon.go`（JSON 列 `json.Marshal/Unmarshal`；summary/params 空对象容错）。
- [ ] **Step 4: 跑通过** `go test ./db -run TestRecon` 全绿。
- [ ] **Step 5: Commit** `git add db/schema.sql db/recon.go db/recon_test.go && git commit -m "feat(db): recon_records 表与 ReconStore（侦察结果沉淀）"`

### Task 2: 六工具归一化器

**Files:**
- Create: `server/recon_normalize.go`
- Test: `server/recon_normalize_test.go`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `var reconToolIDs map[string]bool`（6 工具白名单，见 Global Constraints）
  - `func normalizeRecon(toolID string, params, data map[string]any) (target, rootDomain string, summary map[string]any, ok bool)`——ok=false 跳过该 job。

字段名已从 sidecar 实现核实（`internal/pentesttools/tools/…`）：

| tool_id | target 取自 params | summary 键 |
| --- | --- | --- |
| dir-enum | `target_url` | `rows`(cap500, 元素 path/status/note/tags)、`wildcard`、`total` |
| port-scan | `target` | `ports`(cap500, 元素 target/port/line)、`total` |
| web-fingerprint | `target_url` | `detected_cms`(cap100, 元素 cms_id/name/confidence/source)、`threshold` |
| subdomain-enum | `target` | `rows`(cap500, 元素 subdomain/ip/alive/title)、`offline`、`total_rows` |
| jsfinder | `target_url`，空则 `url_text` 首行 | `urls`(cap500)、`subdomains`(cap100)、`total` |
| http_headers | `url` | `status_code`、`headers`（仅保留 server/x-powered-by/content-type/location/via/cookie 存在的键） |

rootDomain：URL/host 可解析时用 `db.DomainKey(...)`；port-scan 的 CIDR/IP target 留空。

- [ ] **Step 1: 写失败测试** `server/recon_normalize_test.go`：6 工具各一个真实形状样本（字段名按上表）+ 1000 行 rows 的 dir-enum 样本断言 cap=500 + 缺 target 的样本 ok=false + 非白名单 toolID ok=false。
- [ ] **Step 2: 跑失败** `go test ./server -run TestNormalizeRecon`。
- [ ] **Step 3: 实现** `normalizeRecon` + `capRows(v any, n int) []any` 辅助（反射断言 slice，类型不符返回空）。
- [ ] **Step 4: 跑通过**。
- [ ] **Step 5: Commit** `feat(server): 侦察 job 归一化器（6 工具 target/summary 提取）`

### Task 3: sidecar→recon_records 同步器

**Files:**
- Create: `server/recon_sync.go`
- Modify: `desktop/boot.go:112-119`（`EnsurePentestToolsMCP` 成功后调 `srv.StartReconSync()`）
- Test: `server/recon_sync_test.go`

**Interfaces:**
- Consumes: Task 1 `ReconStore.Upsert/HasJobID`、Task 2 `reconToolIDs/normalizeRecon`、`s.pentestTools`（`server/pentest_tools.go:23-27`）、`s.ctx`（server.go:49）。
- Produces: `func (s *Server) StartReconSync()`——nil client 时 no-op，否则起 goroutine。

循环细节：ticker 15s；每轮 `GET {baseURL}/api/jobs?limit=1000`（Bearer adminToken，10s 超时；响应 `{"jobs":[JobView]}`，snake_case，见 `httpapi.go:94-100`）；过滤 `reconToolIDs[j.ToolID] && j.Status=="success" && !HasJobID(j.ID)`；`normalizeRecon` ok 才 Upsert（StdoutTail=`tailBytes(j.Stdout, 8192)`，JobCreatedAt=j.CreatedAt）；任何错误 log 后继续循环。

- [ ] **Step 1: 写失败测试** `server/recon_sync_test.go`：仿 `server/pentest_tools_test.go` 的 fake sidecar（`httptest.Server` 返回固定 `{"jobs":[...]}`）。断言：一次 `reconSyncOnce` 入库 2 条 success 白名单 job、error/非白名单 job 跳过；再跑一次不重复（仍 2 行）；fake 返回 500 时 `reconSyncOnce` 返回 err 且不 panic；`pentestTools == nil` 的 Server 调 `StartReconSync()` 不起循环（不触发任何请求）。
- [ ] **Step 2: 跑失败** `go test ./server -run TestReconSync`。
- [ ] **Step 3: 实现** `recon_sync.go`（goroutine select `s.ctx.Done()`；HTTP 用 `http.NewRequestWithContext`）+ boot.go 一行接线。
- [ ] **Step 4: 跑通过** `go test ./server -run TestReconSync && go build ./...`。
- [ ] **Step 5: Commit** `feat(server): sidecar 侦察 job 后台同步器（15s 轮询去重入库）`

### Task 4: /api/recon REST

**Files:**
- Create: `server/recon_api.go`
- Modify: `server/server.go:973-976`（asset system 路由块后追加 3 行注册）
- Test: `server/recon_api_test.go`

**Interfaces:**
- Consumes: Task 1 store。
- Produces:
  - `GET /api/recon/targets` → `{"targets":[ReconTarget]}`
  - `GET /api/recon/records?target=&tool_id=&limit=` → `{"records":[ReconRecord]}`
  - `DELETE /api/recon/records/{job_id}` → `{"deleted":true}`

- [ ] **Step 1: 写失败测试**：seed 库后走 `mux.ServeHTTP`（仿现有 server handler 测试模式），断言三端点状态码与 JSON 形状、limit clamp、DELETE 后 List 不含该行、未知 job DELETE 返回 404。
- [ ] **Step 2: 跑失败** `go test ./server -run TestReconAPI`。
- [ ] **Step 3: 实现** handlers（`s.m.Assets().Recon()`，nil store → 503「asset store 未启用」，与 taskScopeAdd 同款守卫）+ 路由注册。
- [ ] **Step 4: 跑通过**。
- [ ] **Step 5: Commit** `feat(server): /api/recon/{targets,records} 情报查询 API`

### Task 5: AI 注入块 <recon-context>

**Files:**
- Create: `agent/recon_context.go`、`server/recon_context.go`
- Modify: `agent/deferred.go:53-62`（pentestToolsPolicy 加一条）、`agent/planner.go:401-405`、`agent/worker.go:398-423`、`agent/mainagent.go:139`
- Test: `agent/recon_context_test.go`、`server/recon_context_test.go`

**Interfaces:**
- Consumes: Task 1 store（server 侧）、`ScopeChecker`（`agent/scope.go:17-20`：`Enforce() bool` / `Check(target) (bool, string)`）。
- Produces:
  - `var ReconContextProvider func(check func(target string) (bool, string)) string`（agent 包级，server 装配）
  - `func reconContextBlock(checker ScopeChecker) string`：provider nil → ""；checker nil 或 `!Enforce()` → `ReconContextProvider(nil)`（近期记录回退）；否则传 `checker.Check`。
  - server 侧 `func (s *Server) reconContextBlock(...)` 实现 provider：`s.m.Assets().Recon().List("", "", 40)` → check!=nil 时逐条过滤 → 按 target 分组格式化（设计 §9 格式）→ 超 4096 字节截断并加「已截断，可用 get_recon_results 查询完整结果」→ 无内容返回 ""。装配：`server.New`（server.go:193）末尾 `agent.ReconContextProvider = s.reconContextBlock`。

三个挂载点改动（插入位置在 `deferredSystem(sysBody, def)` 之前，使情报块落在缓存边界内）：

- planner.go：`checker` 变量化（`if as != nil && taskID > 0 { checker = as.ScopeChecker(taskID) }`，复用给既有 `EnforceToolScope`），`sysBody += reconContextBlock(checker)`。
- worker.go：同上（在 intent/asset 块之后、`deferredSystem` 之前）。
- mainagent.go:139：拆出 `sysBody := mainAgentSystem(...)` 变量后追加再调 `deferredSystem`。

chat.go 挂载点**不**注入（无任务 scope 语义，避免噪声）。

- [ ] **Step 1: 写失败测试** `agent/recon_context_test.go`：stub provider 断言三分支（nil provider / nil checker 走 nil / Enforce 时收到 Check）；渲染稳定性：同 stub 两次调用字节一致。`server/recon_context_test.go`：内存库 seed 3 条记录（含 domain/IP/CIDR/诱饵 notexample.com target）+ 真 `TaskScopeChecker`，断言匹配过滤、无 scope 回退取最近、4096 截断标记、空库返回 ""。
- [ ] **Step 2: 跑失败** `go test ./agent -run TestReconContext && go test ./server -run TestReconContextBlock`。
- [ ] **Step 3: 实现** 上述文件与三处挂载；`pentestToolsPolicy` 追加一条：`- 系统提示词中的 <recon-context> 是侦察工作台沉淀的情报（手动/AI 扫描结果）：优先复用其中的指纹/端口/子域/目录结论，不要对已覆盖目标重复扫描；需要完整明细或历史时用 get_recon_results 查询。`
- [ ] **Step 4: 跑通过** + `go test ./agent ./server`（回归 deferredSystem 既有测试）。
- [ ] **Step 5: Commit** `feat(agent): 任务提示词注入 recon-context 情报块（scope 匹配+截断）`

### Task 6: get_recon_results 原生工具

**Files:**
- Create: `agent/tools_recon.go`
- Modify: `agent/tools.go:2137`（PlannerTools）、`agent/tools_insert.go:653`（WorkerTools）、`agent/tools_insert.go:673`（MainAgentTools）
- Test: `agent/tools_recon_test.go`

**Interfaces:**
- Consumes: Task 1 `AssetStore.Recon()`（ToolSet 已有 `t.as *db.AssetStore`，handler 内取 store，不加新字段）。
- Produces: 工具 `get_recon_results`，schema `{target?: string, tool_id?: string(enum 6), limit?: int(默认20,上限100)}`，输出 `{"records":[{tool_id,target,root_domain,summary,params,job_created_at}],"count":n}`；`t.as == nil` → `actool.Errorf("get_recon_results 未启用: AssetStore 未初始化")`（insertAssets 同款守卫，tools_insert.go:205）。

- [ ] **Step 1: 写失败测试**：NewToolSet + SetAssetStore(内存库 Assets) → seed 2 条 → Call 断言返回/过滤/limit；as=nil 断言不可用文案。入参从 `json.RawMessage` 构造。
- [ ] **Step 2: 跑失败** `go test ./agent -run TestGetReconResults`。
- [ ] **Step 3: 实现** `agent/tools_recon.go`（用 `readTool`，`tools.go:286-297` 附近可参照）+ 三个工具列表各加一行 `t.getReconResults()`（`AllDomainTools` 自动并入 → Auto/自定义 agent 可用）。
- [ ] **Step 4: 跑通过** + `go test ./agent`（回归工具清单相关既有测试）。
- [ ] **Step 5: Commit** `feat(agent): get_recon_results 情报查询工具（planner/worker/main 可用）`

### Task 7: 前端面板 registry 抽取（行为不变重构）

**Files:**
- Create: `frontend/src/components/pentest/panelRegistry.tsx`
- Modify: `frontend/src/pages/PentestToolDetailPage.tsx:78-181`
- Test: 既有 `frontend/src/pages/__tests__/pentestToolDetailPage.test.tsx` 全部保持绿

**Interfaces:**
- Produces:
  - `export interface PanelProps { tool: PentestTool; job: PentestJob | null; running: boolean; onRun: (params: Record<string, unknown>) => void; onCancel: () => void; initialTarget?: string }`
  - `export const PENTEST_PANELS: Record<string, ComponentType<PanelProps>>`——12 个映射原样迁移（未命中走 fallback：PentestToolForm+JobConsole，保持在详情页）。
  - `PentestToolForm` 增加可选 prop `initial?: Record<string, unknown>`：仅作为表单初值（现有调用不传，行为不变）。

- [ ] **Step 1: 先跑既有测试基线** `cd frontend && npx vitest run src/pages/__tests__/pentestToolDetailPage.test.tsx` 确认绿。
- [ ] **Step 2: 实现** registry + 详情页改为查表渲染 + PentestToolForm 的 initial 支持。
- [ ] **Step 3: 跑通过** 基线测试 + `npx vitest run src/components/pentest`。
- [ ] **Step 4: Commit** `refactor(ui): 渗透工具面板抽成 panelRegistry 供工作台复用`

### Task 8: /recon 侦察工作台页

**Files:**
- Create: `frontend/src/stores/useReconStore.ts`、`frontend/src/pages/ReconWorkbenchPage.tsx`、`frontend/src/stores/__tests__/useReconStore.test.ts`、`frontend/src/pages/__tests__/reconWorkbenchPage.test.tsx`
- Modify: `frontend/src/router/index.tsx:43-44,105-106`、`frontend/src/lib/pageTabs.ts:9-36`、`frontend/src/layouts/AppLayout.tsx:65-82`

**Interfaces:**
- Consumes: Task 4 REST、Task 7 registry、`usePentestToolsStore`（run/loadJob）、`usePentestJobEvents`（SSE done）、`api`（`lib/api.ts`）。
- Produces:
  - store state：`targets: ReconTarget[]`、`records: ReconRecord[]`、`loadTargets()`（GET /api/recon/targets）、`loadRecords(target)`、`remove(jobId)`；类型与 Go JSON 对齐（snake_case）。
  - 页面布局：左目标列表（可搜索、显示 tools 计数与 last_seen）｜中工具 tabs（6 个固定项：目录枚举/端口扫描/Web 指纹/子域名枚举/JS 接口提取/HTTP 响应头，选中 target 后经 `initialTarget` 预填，面板以 `key={toolId+':'+target}` 重挂载使初值生效）｜右情报汇总（当前 target 的 records 按工具分组渲染 summary；每组可展开明细、可删除）。
  - 刷新：页挂载时 10s 轮询 loadTargets/loadRecords（job 完成后等下一个同步周期入库）；SSE done 事件额外触发一次延迟 12s 的刷新。
  - 侧栏：`NAV_GROUPS[0].items` 在 `/assets` 之后插入 `{ to: '/recon', label: '侦察', icon: Radar, end: true }`（lucide `Radar`）。

- [ ] **Step 1: 写失败测试** store 测试（mock fetch，参照 `stores/__tests__/assets.test.ts` 模式）：loadTargets/loadRecords 请求 URL 与 state、remove 调 DELETE。页面测试（MemoryRouter + mock fetch）：渲染 6 个 tab；点击目标后 records 区只显示该 target；summary 各工具分组标题可见。
- [ ] **Step 2: 跑失败** `npx vitest run src/stores/__tests__/useReconStore.test.ts src/pages/__tests__/reconWorkbenchPage.test.tsx`。
- [ ] **Step 3: 实现** store + 页面 + router/pageTabs（`STATIC_TITLES['/recon']='侦察工作台'`）/AppLayout。
- [ ] **Step 4: 跑通过** + `npx vitest run`（全量回归，已知 flaky 见 memory：taskDetailTabs 先基线对照）。
- [ ] **Step 5: Commit** `feat(ui): 侦察工作台页（目标列表+6 工具执行+情报汇总）`

### Task 9: 一键发起 + 目录页跳转 + 文档

**Files:**
- Modify: `frontend/src/pages/ReconWorkbenchPage.tsx`（发起按钮）、`frontend/src/pages/PentestToolsPage.tsx`（6 张已接入卡加「在工作台打开」）、`docs/pentest-tools.md`、`CHANGELOG.md`
- Test: `frontend/src/pages/__tests__/reconWorkbenchPage.test.tsx`（扩展）、`frontend/src/pages/__tests__/pentestToolsPage.test.tsx`（扩展）

**Interfaces:**
- Consumes: `POST /api/tasks`（createTaskReq，`server/server.go:1795-1817`，返回 201 Task DTO 含 `id`）、`POST /api/tasks/{id}/scope` body `{kind,value,reason}`（server.go:2246-2273，`AddAgentScope` source="manual"）。
- Produces:
  - 前端 `scopeForTarget(target) → {kind, value}`：含 `/` → cidr；IP 字面量 → ip；URL 取 hostname；域名（含子域）→ 子域用 `subdomain`、其余 `root_domain`；解析失败返回 null（按钮禁用）。
  - 发起流程：`goal` = `对 ${target} 进行渗透测试。已有侦察情报：\n` + 按 target 的 records 汇总（每工具一行要点，同设计 §9 风格）；`POST /api/tasks` `{name: "侦察: "+target, description, goal}` → 201 id → `POST /api/tasks/{id}/scope`（reason「侦察工作台发起」）→ `navigate('/tasks/'+id)`；scope 失败不阻塞跳转（log + 继续）。
  - PentestToolsPage：6 个白名单 tool 卡片操作区加 Link「在工作台打开」→ `/recon`。

- [ ] **Step 1: 写失败测试**：发起按钮点击后断言两次 POST 的 body（tasks + scope）与跳转路径（mock fetch 计数）；PentestToolsPage 测试断言 dir-enum 卡片出现「在工作台打开」链接指向 `/recon`。
- [ ] **Step 2: 跑失败**。
- [ ] **Step 3: 实现** + `docs/pentest-tools.md`（新增「侦察工作台」小节：同步机制、/api/recon 端点、注入与 get_recon_results、数据表）+ CHANGELOG 一行。
- [ ] **Step 4: 跑通过** `npx vitest run` 全量 + `go build ./... && go test ./db ./server ./agent` 最终回归。
- [ ] **Step 5: Commit** `feat(ui): 工作台一键发起 AI 渗透任务（情报入 goal+登记 scope）；docs 更新`
