# 阶段智能体与内网资产模型实施计划

**Goal:** 在现有 `planner → worker` 引擎上新增 6 个阶段智能体，并为内网场景补齐网络分段、跳板/隧道、主机访问与可达路径模型。

**Architecture:** 复用每个 agent 已有的独立提示词/技能/工具/MCP/LLM 配置；intent 增加 `phase` 标签，引擎领取后按标签选择阶段 worker；内网模型用 4 张新表 + `assets` 两个空列承载，网络工具挂在现有 `ToolSet` 上，拓扑图在现有 coverage graph 上扩展节点/边。

**Tech Stack:** Go 1.27、SQLite（`db/schema.sql` + 幂等启动迁移）、React 18 + TypeScript + Vitest、现有 `pentest-tools` sidecar MCP。

**Spec:** `docs/superpowers/specs/2026-12-09-phase-agents-and-internal-network-design.md`

## Global Constraints

- 分支 `asset-enrichment-import`；备份在 `C:\Users\HP\Desktop\CTF-PENTEST-backups\20261209-233718\repo-full.tar.gz`。
- 所有 schema 变更必须启动幂等：新表 `CREATE TABLE IF NOT EXISTS`；老库列用 `pragma_table_info` 检查后 `ALTER TABLE ADD COLUMN`。
- 不覆盖用户已有提示词、技能开关、工具绑定、MCP 可见性；播种只用 `ON CONFLICT DO NOTHING` / `SeedPromptIfEmpty`。
- 旧 intent（无 `phase`）必须继续由通用 `worker` 执行；通用 worker 的提示词/工具/技能不变。
- 清理阶段只回收本平台/本次测试产生的产物；禁止实现目标日志清理、时间戳伪造、取证规避。
- `gofmt` 只对新文件执行；旧文件整文件重排会产生 diff 噪音。
- 每步测试命令：`go test ./db/ -run <Test> -count=1`、`go test ./agent/ -run <Test> -count=1`、`go test ./server/ -run <Test> -count=1`；前端 `cd frontend && npx vitest run <file>`。
- 每个任务单独提交；提交信息末尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## Review Focus

- **阶段路由 + 固定 profile 的 worker pool**：改 `workerLoop` 先领取再选 worker 时，pinned slot 必须按 `(profileID, phase)` 取 worker，失败回退 pinned 通用 worker；测试要覆盖。
- **MCP 工具级可见性**：没有 `mcp_tool_name` 行时必须保持 server 级全量；只有显式工具行才过滤；测试要覆盖两种路径。
- **老库迁移**：`Open` 两次、老 schema、重复调用 `ensureAssetNetworkColumns` 都不得报错；测试要覆盖。
- **coverage graph 旧数据**：无 segment/pivot 的任务，输出节点/边/zone 与改造前一致；测试要覆盖。
- **planner 提示词被用户覆盖**：阶段指南是代码注入，不依赖 DB 提示词；测试要覆盖 override 后仍出现指南。
- **cleanup 闸门**：planner 调 `add_intent(phase=cleanup)` 必须报错；human origin + `cleanup_approved=true` 才允许。
- **insert_assets 网络关联**：资产 upsert 成功后回写 `segment_id/via_pivot_id`；回写失败不能丢资产，只记 error。
- **任务隔离**：pivots/host_access/network_paths 按 task_id 隔离，跨任务读取不到。
- **前端未知 kind**：旧后端返回七种 kind 时不能崩；新 kind 映射到 `segment`/`pivot` 后布局正常。

---

### Task 1: 网络模型 schema、迁移与 Asset 字段

**Files:**
- Modify: `db/schema.sql`
- Modify: `db/db.go:230-240`（在 `ensureAssetImportColumns` 后调用）
- Modify: `db/assets.go:17-60`（`Asset` 加字段）
- Create: `db/network.go`（迁移函数 + `NetworkStore` 骨架）
- Test: `db/assets_network_test.go`

**Interfaces:**
- Produces: `func ensureAssetNetworkColumns(ctx context.Context, e schemaQueryExecer) error`
- Produces: `type NetworkStore struct { db *DB }`；`func (s *AssetStore) Network() *NetworkStore`
- Produces: `Asset.SegmentID *int64`、`Asset.ViaPivotID *int64`，并由 `assetSelectCols`/`scanAssets` 填充。

- [ ] **Step 1: 写失败测试** — `db/assets_network_test.go`：
  - `TestAssetNetworkColumnsAndTables`：`Open(temp dsn)` 后查 `pragma_table_info('assets')`，断言包含 `segment_id`、`via_pivot_id`；查 `sqlite_master` 断言 `network_segments`、`pivots`、`host_access`、`network_paths` 四表存在。
  - `TestEnsureAssetNetworkColumnsIdempotent`：连续调用 `ensureAssetNetworkColumns` 两次，均返回 nil。
  - `TestAssetSelectIncludesNetworkColumns`：插入一条 ip 资产，直接 SQL 更新两列，`GetByIDs` 返回的 `Asset.SegmentID/ViaPivotID` 非空。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestAssetNetworkColumnsAndTables|TestEnsureAssetNetworkColumnsIdempotent' -count=1`；预期 `no such column/table` 或函数未定义。
- [ ] **Step 3: 实现** —
  - `db/schema.sql` 按 spec §5.1 建四张表（含 CHECK、唯一索引）；`assets` 新库建表语句加 `segment_id`、`via_pivot_id` 两列。
  - `db/network.go` 写 `ensureAssetNetworkColumns`：列 DDL 为 `segment_id INTEGER REFERENCES network_segments(id) ON DELETE SET NULL`、`via_pivot_id INTEGER REFERENCES pivots(id) ON DELETE SET NULL`；索引 `idx_assets_segment`、`idx_assets_via_pivot`。
  - `db/db.go` 在 `ensureAssetImportColumns` 之后调用新函数。
  - `db/assets.go` 的 `Asset` 增加两个 `*int64` JSON 字段；`assetSelectCols` 末尾追加 `COALESCE(segment_id,0), COALESCE(via_pivot_id,0)`，`scanAssets` 用两个 `sql.NullInt64` 扫描并填回；`AssetStore.Network()` 返回 `&NetworkStore{db: s.db}`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2，预期 `ok`。
- [ ] **Step 5: 提交** — `git add db/schema.sql db/db.go db/assets.go db/network.go db/assets_network_test.go && git commit -m "feat(db): 网络分段/跳板/访问/路径 schema 与老库迁移"`。

---

### Task 2: 网络分段存储

**Files:**
- Modify: `db/network.go`
- Test: `db/network_segments_test.go`

**Interfaces:**
- Consumes: `NetworkStore`
- Produces:
  ```go
  type NetworkSegment struct { ID int64; CompanyID *int64; CIDR, Label, Layer string; ParentID *int64; SourceTaskID *int64; Source, Confidence, Evidence string; CreatedAt, UpdatedAt string }
  type SegmentReq struct { CompanyID *int64; CIDR, Label, Layer string; ParentID *int64; SourceTaskID int64; Source, Confidence, Evidence string }
  func (n *NetworkStore) UpsertSegment(req SegmentReq) (int64, error)
  func (n *NetworkStore) ListSegments(companyID *int64, taskID int64) ([]NetworkSegment, error)
  func (n *NetworkStore) GetSegment(id int64) (*NetworkSegment, error)
  ```

- [ ] **Step 1: 写失败测试** — `db/network_segments_test.go`：
  - `TestUpsertSegmentIdempotent`：同 `company_id+cidr` 调两次，第二次 label 不同；断言 id 相同、label 已更新、表内仅 1 行。
  - `TestUpsertSegmentValidatesCIDRAndLayer`：`10.0.0.0/33` 报错；`layer="dmz"` 报错；合法 `10.0.0.0/24`+`internal` 成功。
  - `TestListSegmentsByCompanyAndTask`：两个公司各一段 + 一个 `source_task_id` 段；断言按 company 过滤、按 task 过滤都只返回预期行。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestUpsertSegment|TestListSegments' -count=1`；预期编译失败/未定义。
- [ ] **Step 3: 实现** — `net.ParseCIDR` 校验；`layer` 只接受 `internet|boundary|internal`；`confidence` 只接受 `observed|inferred`（空值默认 `inferred`）；upsert 用 `(COALESCE(company_id,0), cidr)` 唯一索引 + `ON CONFLICT DO UPDATE SET label/layer/parent_id/evidence`；`ListSegments` 的 `taskID>0` 过滤为 `source_task_id=? OR company_id IN (...)`, `taskID=0` 不按任务过滤。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add db/network.go db/network_segments_test.go && git commit -m "feat(db): 网络分段存储"`。

---

### Task 3: 跳板、主机访问与可达路径存储

**Files:**
- Modify: `db/network.go`
- Test: `db/network_pivots_test.go`

**Interfaces:**
- Produces:
  ```go
  type Pivot struct { ID, TaskID int64; EntryAssetID *int64; Kind, ListenHost string; ListenPort *int; ProxyURL, RemoteHost string; RemotePort *int; TargetCIDR string; TargetSegmentID *int64; Status string; OwnerIntentID *int64; OwnerPhase, Evidence, CreatedAt, LastCheckAt string }
  type PivotReq struct { TaskID int64; EntryAssetID *int64; Kind, ListenHost string; ListenPort *int; ProxyURL, RemoteHost string; RemotePort *int; TargetCIDR string; TargetSegmentID *int64; OwnerIntentID *int64; OwnerPhase, Evidence string }
  type HostAccess struct { ID, TaskID, AssetID int64; Kind, Privilege, Username, CredentialRef string; PivotID *int64; Status, Evidence string; OwnerIntentID *int64; CreatedAt, UpdatedAt string }
  type HostAccessReq struct { TaskID, AssetID int64; Kind, Privilege, Username, CredentialRef string; PivotID *int64; Status, Evidence string; OwnerIntentID *int64 }
  type NetworkPath struct { ID, TaskID int64; SrcKind string; SrcID int64; DstKind string; DstID int64; Rel string; PivotID *int64; Confidence, Evidence, CreatedByPhase, CreatedAt string }
  type PathReq struct { TaskID int64; SrcKind string; SrcID int64; DstKind string; DstID int64; Rel string; PivotID *int64; Confidence, Evidence, CreatedByPhase string }
  func (n *NetworkStore) CreatePivot(req PivotReq) (int64, error)
  func (n *NetworkStore) ListPivots(taskID int64, status string) ([]Pivot, error)
  func (n *NetworkStore) ClosePivot(taskID, id int64, reason string) error
  func (n *NetworkStore) UpsertHostAccess(req HostAccessReq) (int64, error)
  func (n *NetworkStore) ListHostAccess(taskID int64, assetID int64, status string) ([]HostAccess, error)
  func (n *NetworkStore) SetHostAccessStatus(taskID, id int64, status string) error
  func (n *NetworkStore) AddPath(req PathReq) (int64, error)
  func (n *NetworkStore) ListPaths(taskID int64) ([]NetworkPath, error)
  func (n *NetworkStore) SetAssetNetwork(assetID int64, segmentID, pivotID *int64) error // nil = NULL；调用方只在至少一个非 nil 时调用
  func (n *NetworkStore) ActiveAccessExists(taskID int64, assetIDs []int64) (bool, error)
  func (n *NetworkStore) ActivePivotExists(taskID int64) (bool, error)
  ```
- [ ] **Step 1: 写失败测试** — `db/network_pivots_test.go`：
  - `TestCreatePivotAndTaskIsolation`：任务 A 建 pivot，任务 B `ListPivots` 看不到。
  - `TestClosePivot`：`ClosePivot` 后 status=closed、evidence 含 reason；`ListPivots(taskID,"active")` 不返回。
  - `TestUpsertHostAccessIdempotentAndActive`：同 `(task,asset,kind,credential_ref)` 两次 → 同 id；`ActiveAccessExists` 对 asset_ids 返回 true。
  - `TestAddPathIdempotent`：同 src/dst/rel/pivot 两次 → 同 id、1 行。
  - `TestSetAssetNetwork`：创建 ip 资产后设置 segment/pivot；查 `assets.segment_id/via_pivot_id` 生效。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestCreatePivot|TestClosePivot|TestUpsertHostAccess|TestAddPath|TestSetAssetNetwork' -count=1`。
- [ ] **Step 3: 实现** — task_id 必填；pivot kind/status、host_access kind/privilege/status、path src/dst/rel 做枚举校验；`ClosePivot` 更新 status/evidence/last_check_at；`UpsertHostAccess` 用唯一索引 upsert；`AddPath` 用唯一索引 `INSERT ... ON CONFLICT DO NOTHING` 后查 id；`SetAssetNetwork` 只更新指定列，nil 表示不改（用两个 `COALESCE` 或多条 SQL）。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add db/network.go db/network_pivots_test.go && git commit -m "feat(db): 跳板/主机访问/可达路径存储"`。

---

### Task 4: 分区推导与 coverage graph 扩展

**Files:**
- Modify: `db/task_scope.go:380-470`（`CoverageGraphNode`、`coverageZone`）
- Modify: `db/task_scope.go:480-635`（`BuildCoverageGraph`）
- Test: `db/task_scope_network_test.go`

**Interfaces:**
- Consumes: `NetworkStore.ListSegments/ListPivots/ListHostAccess/ListPaths`（Task 2/3）
- Produces: `CoverageGraphNode` 新字段 `SegmentID int64`、`SegmentLayer string`、`SegmentLabel string`、`ViaPivotID int64`、`PivotKind string`、`PivotStatus string`、`AccessKind string`、`AccessPrivilege string`；`CoverageGraphEdge.Rel string`
- Produces: `coverageZone` 优先用 segment layer，其次 via_pivot→internal，最后旧 IP/kind 回退。

- [ ] **Step 1: 写失败测试** — `db/task_scope_network_test.go`：
  - `TestCoverageZonePrefersSegmentLayer`：构造 `CoverageGraphNode{Kind:"service", IP:"10.0.0.5", SegmentLayer:"boundary"}`，断言 zone=boundary 且 reason 含网段。
  - `TestCoverageZoneViaPivotFallsBackInternal`：`Kind:"ip", IP:"203.0.113.9", ViaPivotID:7`，断言 internal。
  - `TestCoverageGraphIncludesSegmentPivotAndPath`：建任务/资产/segment/pivot/access/path，调用 `BuildCoverageGraph`；断言存在 `kind=segment`、`kind=pivot` 节点，边包含 `asset→segment`、`pivot→segment`、path 边且 `Rel` 非空；资产节点带 access 字段。
  - `TestCoverageGraphLegacyUnchanged`：不建任何网络数据，断言节点 kind 集合仍只有旧七种、zone 与改造前一致。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestCoverageZone|TestCoverageGraph' -count=1`。
- [ ] **Step 3: 实现** —
  - `CoverageGraphNode` 加字段（`json` tag snake_case）；`CoverageGraphEdge` 加 `Rel string json:"rel,omitempty"`。
  - `coverageZone`：`SegmentLayer` 非空 → 用它；`ViaPivotID>0` → internal；否则旧逻辑。
  - `BuildCoverageGraph` 主查询加 `a.segment_id`、`s.layer`、`s.label`、`a.via_pivot_id`（`LEFT JOIN network_segments s`）；节点填充新字段。
  - 查询任务 segments/pivots/access/paths；新增节点 key `s:<id>`、`p:<id>`；边 `asset→segment`、`pivot→entry asset`、`pivot→target segment`、paths；path 边带 `Rel`。
  - 只读/closed pivot 仍加入，`PivotStatus` 标记。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add db/task_scope.go db/task_scope_network_test.go && git commit -m "feat(db): 分区按网段/跳板推导，拓扑图加入分段与可达路径"`。

---

### Task 5: 网络工具与 insert_assets 关联

**Files:**
- Create: `agent/tools_network.go`
- Modify: `agent/tools_insert.go:122-380`（`insertAssets`）
- Modify: `agent/tools_insert.go:653-690`（`WorkerTools` 纳入网络工具）
- Modify: `agent/tools_insert.go:700-715`（`AllDomainTools` 自动包含）
- Modify: `agent/tools.go:2136-2150`（`PlannerTools` 如需只读 `list_network_map`）
- Test: `agent/tools_network_test.go`

**Interfaces:**
- Consumes: `ToolSet.as`、`NetworkStore`（Task 2/3）、`t.taskID`、`t.ownerNode`
- Produces: `func (t *ToolSet) needNetwork(name string, run func(context.Context, json.RawMessage) (actool.Result, error)) func(context.Context, json.RawMessage) (actool.Result, error)`（`t.as==nil` 时返回明确错误）
- Produces: tools `register_network_segment`、`register_pivot`、`close_pivot`、`upsert_host_access`、`list_network_map`、`link_network_path`
- Produces: `insert_assets` 每个 item 可选 `segment_id`、`via_pivot_id`；upsert 成功后 `SetAssetNetwork`（仅当至少一个非 nil）
- Produces: `list_network_map` 同时加入 `PlannerTools` 与 `MainAgentTools`（planner/main 需要读网络图做规划）。

- [ ] **Step 1: 写失败测试** — `agent/tools_network_test.go`：
  - 建测试 DB + task + ToolSet（参考 `agent/insert_assets_test.go`）。
  - `TestRegisterSegmentTool`：调用工具后 DB 有 segment，返回 id。
  - `TestRegisterPivotTool`：建 entry asset 后调用，DB 有 pivot + 两条 path（entry→pivot、pivot→target segment）。
  - `TestClosePivotTool`：调用后 status=closed。
  - `TestUpsertHostAccessTool`：调用两次同键 → 同 id。
  - `TestListNetworkMapTool`：返回 segments/pivots/accesses/paths，且不跨任务。
  - `TestInsertAssetsLinksSegmentAndPivot`：item 带 `segment_id/via_pivot_id`，调用后查 `assets` 两列。
  - `TestInsertAssetsLinkFailureKeepsAsset`：传不存在的 pivot_id，资产仍插入，errors 含回写失败。
- [ ] **Step 2: 跑测试确认失败** — `go test ./agent/ -run 'TestRegisterSegmentTool|TestRegisterPivotTool|TestClosePivotTool|TestUpsertHostAccessTool|TestListNetworkMapTool|TestInsertAssetsLinks' -count=1`。
- [ ] **Step 3: 实现** —
  - `tools_network.go` 用 `readTool/writeTool` + `t.needNetwork(name, run)`（nil store 返回明确错误，仿 `needExploration`）。
  - 工具 schema 按 spec §5.4；`register_pivot` 自动 `AddPath`（失败只记 warnings，不阻断 pivot 创建）。
  - `insertAssets` 的 `assetInputItem` 增加 `SegmentID *int64`、`ViaPivotID *int64`；在 `results = append(...)` 前，仅当 `SegmentID != nil || ViaPivotID != nil` 时调用 `t.as.Network().SetAssetNetwork(id, item.SegmentID, item.ViaPivotID)`；失败追加 error 但不丢资产。
  - `WorkerTools` 加 `t.listNetworkMap()`、`t.registerNetworkSegment()`、`t.registerPivot()`、`t.closePivot()`、`t.upsertHostAccess()`、`t.linkNetworkPath()`；`PlannerTools`/`MainAgentTools` 加 `t.listNetworkMap()`；`AllDomainTools` 自动包含。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add agent/tools_network.go agent/tools_insert.go agent/tools.go agent/tools_network_test.go && git commit -m "feat(agent): 网络分段/跳板/访问工具与资产关联"`。

---

### Task 6: 阶段 agent 定义与提示词

**Files:**
- Modify: `db/db.go:265-292`（`builtinAgents`）
- Modify: `agent/promptcatalog.go:133-147`（`BuiltinPromptSeeds`）
- Test: `db/db_phase_agents_test.go`、`agent/promptcatalog_test.go`

**Interfaces:**
- Produces: 6 个 agent key：`recon`、`vuln_test`、`exploit`、`privesc`、`lateral`、`cleanup`
- Produces: `BuiltinPromptSeeds()` 包含六者

- [ ] **Step 1: 写失败测试** —
  - `db/db_phase_agents_test.go`：`TestPhaseAgentsSeeded`：`Open` 后 `GetAgentByKey` 六者均存在、`Role=="worker"`、`Builtin==true`；重复 Open 后 count 不重复。
  - `agent/promptcatalog_test.go` 增加 `TestPhasePromptSeeds`：`BuiltinPromptSeeds()` 六 key 均非空，且 cleanup 提示词包含“不碰目标日志/审计/取证”。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run TestPhaseAgentsSeeded -count=1 && go test ./agent/ -run TestPhasePromptSeeds -count=1`。
- [ ] **Step 3: 实现** —
  - `builtinAgents` 追加六行（名称/职责/`interactiveShell`/`runSeconds` 按 spec §4.1）。
  - `promptcatalog.go` 写六个 `const ...DefaultTmpl`，按 spec §4.7 的六段结构；加入 `BuiltinPromptSeeds` map。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add db/db.go agent/promptcatalog.go db/db_phase_agents_test.go agent/promptcatalog_test.go && git commit -m "feat(agent): 六阶段 agent 定义与默认提示词"`。

---

### Task 7: 阶段工具/技能绑定与清理技能

**Files:**
- Modify: `agent/toolcatalog.go:34-102`（`builtinToolsByAgent`、`order`）
- Create: `server/phase_agents_seed.go`（工具/技能/MCP 播种）
- Create: `desktop/skills/pentest-cleanup/SKILL.md`
- Modify: `server/server.go:299-306`（调用阶段播种）
- Test: `agent/toolcatalog_phase_test.go`、`server/phase_agents_seed_test.go`

**Interfaces:**
- Consumes: 六 agent key（Task 6）、网络工具（Task 5）
- Produces: `func (s *Server) seedPhaseAgents() error`，内部依次调用工具/技能/MCP/清理技能播种
- Produces: `phaseAgentSkillVisibility map[string][]string`
- Produces: `func (d *DB) SeedAgentSkillVisibilityIfAbsent(agentID int64, skillName string) error`（`INSERT ... ON CONFLICT DO NOTHING`，避免复用 `ToggleSkillVisibility` 的 upsert 把用户关闭的技能重新打开）

- [ ] **Step 1: 写失败测试** —
  - `agent/toolcatalog_phase_test.go`：`TestBuiltinToolSeedsPhaseBindings`：断言 `record_fact` 六阶段都有；`report_finding` 只在 vuln_test/exploit/privesc/lateral；`register_pivot` 在 exploit/lateral；`close_pivot` 在 lateral/cleanup。
  - `server/phase_agents_seed_test.go`：`TestSeedPhaseAgentToolBindingsIdempotent`：调用两次，工具 agents 数组不重复；`TestSeedPhaseAgentSkillsIdempotent`：调用两次，技能可见性行数不变；`TestSeedCleanupSkillOnlyIfMissing`：目录不存在时写入，存在时内容不变。
- [ ] **Step 2: 跑测试确认失败** — `go test ./agent/ -run TestBuiltinToolSeedsPhaseBindings -count=1 && go test ./server/ -run 'TestSeedPhaseAgent|TestSeedCleanupSkill' -count=1`。
- [ ] **Step 3: 实现** —
  - `builtinToolsByAgent` 加六个 key；`order` 加六者；共享工具按 spec §4.5 矩阵加入。
  - `phase_agents_seed.go`：
    - `seedPhaseAgentToolBindings`：flag `phase_agents_tool_bindings_v1`；对每个 phase 调用 `AddAgentToToolBinding`。
    - `seedPhaseAgentSkills`：flag `phase_agents_skills_v1`；`phaseAgentSkillVisibility` 按 spec §4.6；调用 `SeedAgentSkillVisibilityIfAbsent`（不是 `ToggleSkillVisibility`）。
    - `seedCleanupSkill`：flag `phase_agents_cleanup_skill_v1`；`os.Stat(skillDir/pentest-cleanup/SKILL.md)` 不存在才写内置内容。
  - `server.go` 在 `seedCtfSkills` 附近调用 `s.seedPhaseAgents()`。
  - 新建清理技能文件，内容按 spec §8。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add agent/toolcatalog.go server/phase_agents_seed.go desktop/skills/pentest-cleanup/SKILL.md server/server.go agent/toolcatalog_phase_test.go server/phase_agents_seed_test.go && git commit -m "feat(agent): 阶段工具/技能绑定与清理技能"`。

---

### Task 8: MCP 工具级可见性

**Files:**
- Modify: `db/config.go:1048-1120`
- Modify: `server/assembly.go:26-170`
- Modify: `server/phase_agents_seed.go`
- Modify: `server/pentest_tools.go:38-130`（`EnsurePentestToolsMCP` 创建/发现 server 后调用阶段 MCP 播种）
- Test: `db/mcp_tool_visibility_test.go`、`server/assembly_test.go`

**Interfaces:**
- Produces:
  ```go
  func (d *DB) AgentVisibleMCPTools(agentID, serverID int64) ([]string, bool, error) // names, hasToolRows
  func (d *DB) SetAgentMCPToolVisibility(agentID, serverID int64, toolNames []string) error // UI 全量替换
  func (d *DB) AddAgentMCPToolVisibility(agentID, serverID int64, toolName string) error // 播种只增不改，ON CONFLICT DO NOTHING
  ```
- Consumes: `agent_visibility.mcp_tool_name`
- Produces: `wireAgentAugment` 在组装 `serverTools` 时按工具名过滤。

- [ ] **Step 1: 写失败测试** —
  - `db/mcp_tool_visibility_test.go`：`TestAgentVisibleMCPTools`：无行返回 `hasToolRows=false`；写两条工具名后返回两条且 `hasToolRows=true`；`SetAgentMCPToolVisibility` 替换旧集合。
  - `server/assembly_test.go` 增加 `TestAugmentToolsMCPToolFilter`：fake MCP server 有 3 工具；agent 只有 `t1` 的工具行 → 只出现 t1；删除工具行、保留 server 行 → 3 个全出现。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run TestAgentVisibleMCPTools -count=1 && go test ./server/ -run TestAugmentToolsMCPToolFilter -count=1`。
- [ ] **Step 3: 实现** —
  - `AgentVisibleMCPTools` 查 `agent_visibility WHERE agent_id=? AND resource_kind='mcp' AND resource_id=? AND enabled AND mcp_tool_name<>''`；`hasToolRows` 为是否有任何非空工具行。
  - `SetAgentMCPToolVisibility` 事务内删该 agent/server 的 `mcp_tool_name<>''` 行，再逐条插入；`AddAgentMCPToolVisibility` 只 `INSERT ... ON CONFLICT DO NOTHING`。
  - `wireAgentAugment`：在 `mcpIDs` 之外读 `AgentVisibleMCPTools`；构造 `allowedTools map[string]bool`；若 `hasToolRows`，`serverTools[m.Name]` 只追加允许的工具，未允许的 `continue`；无工具行保持旧行为。
  - `phase_agents_seed.go` 增加 `seedPhaseAgentMCPTools`：flag `phase_agents_mcp_tools_v1`；找到 `Pentest Tools` server；按 spec §4.6 矩阵调用 `AddAgentMCPToolVisibility`（只增，不覆盖用户编辑）；sidecar 不存在时跳过并**不落 flag**（下次启动重试）。
  - `EnsurePentestToolsMCP` 在创建/发现 server 后调用 `s.seedPhaseAgentMCPTools()`，让首次启动（sidecar 晚于 server.New 注册）也能立即播种。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add db/config.go server/assembly.go server/phase_agents_seed.go db/mcp_tool_visibility_test.go server/assembly_test.go && git commit -m "feat(mcp): 按 agent 工具级可见性，隔离阶段工具"`。

---

### Task 9: Worker 参数化 agentKey

**Files:**
- Modify: `agent/worker.go:40-90`（`Worker` 字段）
- Modify: `agent/worker.go:219-290`（`workerSystem`）
- Modify: `agent/worker.go:379-530`（`execute` 的 `AugmentTools`/settlement）
- Test: `agent/worker_prompt_test.go`

**Interfaces:**
- Produces: `func (w *Worker) SetAgentKey(key string)`；`w.agentKey` 默认 `"worker"`
- Produces: `func workerSystem(agentKey, proxyAddr, caCert, dataDir, runDir string) string`
- Consumes: `renderSystem(agentKey, tmpl, vars)`、`BuiltinPromptSeeds()`

- [ ] **Step 1: 写失败测试** — `agent/worker_prompt_test.go` 增加：
  - `TestWorkerSystemUsesPhasePrompt`：`workerSystem("recon", ...)` 含“信息收集”且不含通用 worker 的“执行者”标题；`workerSystem("worker", ...)` 保持旧文案。
  - `TestWorkerAgentKeyDefaultsToWorker`：新 `Worker` 的 `agentKey=="worker"`；`SetAgentKey("exploit")` 后生效。
- [ ] **Step 2: 跑测试确认失败** — `go test ./agent/ -run 'TestWorkerSystemUsesPhasePrompt|TestWorkerAgentKeyDefaults' -count=1`。
- [ ] **Step 3: 实现** —
  - `Worker` 加 `agentKey string`；`NewWorker` 设 `"worker"`；`SetAgentKey` 空值回退 `"worker"`。
  - `workerSystem` 签名加 `agentKey`；`renderSystem` 用 `phaseDefaultTmpl(agentKey)`（查 `BuiltinPromptSeeds`，没有则 `workerDefaultTmpl`）。
  - `execute` 中 `AugmentTools(ctx, w.agentKey, base)`、`wrapupSettlement(w.agentKey,...)`、`wrapupSettlementForTask(w.agentKey,...)`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add agent/worker.go agent/worker_prompt_test.go && git commit -m "feat(agent): worker 支持阶段 agentKey，提示词/工具按阶段装配"`。

---

### Task 10: intent phase 字段与 planner 指南

**Files:**
- Modify: `agent/tools.go:1044-1160`（`intentItem`、`addIntent` schema/handler）
- Modify: `agent/tools.go` 的 `addOneIntent`（写 payload phase）
- Modify: `agent/planner.go` 或 `agent/prompt.go`（planner 系统提示追加 `phaseRoutingGuidance`）
- Test: `agent/intent_phase_test.go`、`agent/prompt_test.go`

**Interfaces:**
- Produces: `intentItem.Phase string json:"phase"`
- Produces: `const phaseRoutingGuidance`；`plannerSystem` 末尾在 `phase_agents_enabled=true` 时追加
- Produces: `func normalizeIntentPhase(raw string) (string, error)`；空→`""`，合法六值原样，非法报错
- Produces: `var PhaseAgentsEnabled func() bool`（包级钩子，默认 `true`；server 启动时接 `pg.GetBool("phase_agents_enabled", true)`）
- Consumes: `ToolSet` 新增 `allowCleanupPhase bool`；planner 构造时 false，mainagent true
- Produces: `addOneIntent` 用 `t.worker` 作为 intent origin（mainagent 的 `"human"` / planner 的 `"planner"`），不再硬编码 `"planner"`。

- [ ] **Step 1: 写失败测试** — `agent/intent_phase_test.go`：
  - `TestAddIntentStoresPhase`：调用 `add_intent` 带 `phase="recon"`；查节点 payload `$.phase=="recon"`。
  - `TestAddIntentRejectsUnknownPhase`：`phase="foo"` 返回错误且不建节点。
  - `TestAddIntentStoresWorkerOrigin`：planner ToolSet 创建的 intent origin=`"planner"`；main ToolSet 创建的 origin=`"human"`。
  - `TestPlannerCannotCreateCleanupIntent`：planner ToolSet 调 `add_intent(phase=cleanup)` 报错；main ToolSet 同调用成功。
  - `TestAddIntentRejectsPhaseWhenDisabled`：setting `phase_agents_enabled=false` 时任何非空 phase 报错。
  - `TestPlannerPromptIncludesPhaseGuidance`：planner 系统提示含 `phaseRoutingGuidance` 的关键句（“exploit 必须锚定 confirmed finding/observed fact”）；setting 关闭时不含。
- [ ] **Step 2: 跑测试确认失败** — `go test ./agent/ -run 'TestAddIntent|TestPlannerCannotCreateCleanup|TestPlannerPromptIncludesPhaseGuidance' -count=1`。
- [ ] **Step 3: 实现** —
  - `intentItem` 加 `Phase`；`addIntent` 顶层/批量 schema 加 `phase` 枚举描述。
  - `addOneIntent` 校验 phase；把 `"phase"` 写进 `payload` map（与 summary/asset_ids 同处）；`AddIntent(..., origin)` 的 origin 传 `t.worker`（空则 `"planner"`）。
  - `ToolSet` 加 `allowCleanupPhase`；`addOneIntent` 在 `phase=="cleanup" && !allowCleanupPhase` 时报错；planner 构造处设 false，mainagent 设 true。
  - planner 系统提示末尾在 `phase_agents_enabled` 为 true 时追加 `phaseRoutingGuidance`（代码注入，不受 DB override 影响）；指南内容按 spec §4.2。
  - `PhaseAgentsEnabled` 用包级钩子（仿 `PromptOverride`），server 启动时接线到 `pg.GetBool("phase_agents_enabled", true)`；agent 包不直接持有 DB。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add agent/tools.go agent/planner.go agent/prompt.go agent/intent_phase_test.go agent/prompt_test.go && git commit -m "feat(agent): intent 阶段标签与 planner 调度指南"`。

---

### Task 11: 引擎按阶段路由 worker

**Files:**
- Modify: `server/task_llm.go:22-31`（`taskAgentBundle`）
- Modify: `server/task_llm.go:725-840`（`agentsForTask`、`workerForTaskSlot`）
- Modify: `server/engine.go:150-160`、`744-760`、`1013-1095`（resolver/workerLoop/runWorkerStep）
- Modify: `server/engine.go:1320-1345`（`runDetachedIntent` 的 pinned 解析）
- Modify: `server/server.go:230-235`（接线）
- Test: `server/engine_phase_test.go`

**Interfaces:**
- Produces: `Engine.SetWorkerIntentResolver(func(t *Task, slot WorkerSlot, intent *db.Node) (*agent.Worker, error))`
- Produces: `taskAgentBundle.phaseWorkers map[string]*agent.Worker`、`pinnedPhaseWorkers map[int64]map[string]*agent.Worker`
- Produces: `func phaseOfIntent(n *db.Node) string`（读 payload `$.phase`，空→""）
- Produces: `db.(*ExplorationStore).BlockIntentWithReason(id int64, reason string) error`
- Consumes: `SetAgentKey`（Task 9）、`agentMaxTurns/agentRunSeconds/webSearchFor`（已有）、`agent.PhaseAgentsEnabled`（Task 10）

- [ ] **Step 1: 写失败测试** — `server/engine_phase_test.go`（复用现有 fake provider/engine 测试的 helper；若无则构造最小 `Task` + `ExplorationStore`）：
  - `TestPhaseOfIntent`：payload 有/无 phase/非法 JSON 的返回值。
  - `TestBlockIntentWithReason`：DB 层设置 blocked + reason，`GetNode` 能读出。
  - `TestEngineRoutesIntentToPhaseWorker`：注册 resolver，记录收到的 intent phase；领取一条 `phase=exploit` 的 intent，断言 resolver 收到 exploit 且执行的是应 worker。
  - `TestEngineFallsBackWhenPhaseAgentDisabled`：resolver 返回 nil + strict=false，断言回落到通用 worker 且活动里出现阶段回退说明（`Kind:"text"`, `Worker:"system"`）。
  - `TestEngineStrictBlocksWhenPhaseAgentDisabled`：strict=true，断言 intent blocked、reason 含阶段名。
  - `TestEngineIgnoresPhaseWhenDisabled`：`phase_agents_enabled=false` 时 resolver 不被调用，通用 worker 执行。
  - `TestPinnedSlotUsesPhaseWorker`：`slot.ProfileID>0`，resolver 收到 phase 且返回 pinned phase worker。
- [ ] **Step 2: 跑测试确认失败** — `go test ./server/ -run 'TestPhaseOfIntent|TestBlockIntentWithReason|TestEngine.*Phase' -count=1`。
- [ ] **Step 3: 实现** —
  - `taskAgentBundle` 加 `phaseWorkers`/`pinnedPhaseWorkers`。
  - `agentsForTask` 复用现有构造逻辑；新增 `buildTaskWorker(t, runtime, model, agentKey)` 帮助函数（避免复制 15 行 Set*）。
  - `workerForTaskSlot(t, slot, phase)`：pinned 缓存 key `(profileID, phase)`；phase 为空用 `"worker"`。
  - `Engine` 加 `workerResolveIntent`；`SetWorkerIntentResolver`。
  - `workerLoop`：仍先用 `workerResolve`/`snapshotFor` 拿 fallback worker（保持可用性上报）；`runWorkerStep` 签名改为 `runWorkerStep(ctx, t, slot, fallback)`，内部先 `claimNext`，再 `e.workerResolveIntent(t, slot, intent)`；resolver 为 nil 或失败时按 `phase_agents_strict` 回退/blocked。
  - 阶段 worker 的显示名：`name = phase + "#" + slot.Name`（phase 为空保持原 name），传给 `runIntent`/`emit`。
  - 回退/blocked 活动用现有 `Kind:"text"`、`Worker:"system"`，Summary 说明阶段和原因；不新增 ActivityKind。
  - `db/exploration.go` 增加 `BlockIntentWithReason`：`UPDATE exploration_nodes SET state='blocked', blocked_reason=? WHERE id=? AND exploration_id=? AND kind='intent'`。
  - `runDetachedIntent` 在拿到 node 后同样调用 `workerResolveIntent`（slot 从 owner/plan 推导；无 pinned 用 `slot{Name:owner}`）。
  - `server.New` 里 `s.engine.SetWorkerIntentResolver(s.workerForTaskIntent)`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add server/task_llm.go server/engine.go server/server.go db/exploration.go server/engine_phase_test.go && git commit -m "feat(server): 引擎按 intent 阶段路由 worker"`。

---

### Task 12: 阶段前置条件与清理审批

**Files:**
- Create: `server/engine_phase_gate.go`
- Modify: `server/engine.go`（`runIntent` 开头调用 gate）
- Modify: `db/settings.go`（cleanup 审批读写）
- Create: `server/phase_tools.go`（host 工具 `approve_cleanup`）
- Modify: `server/orchestration.go:34-50`（把 `approve_cleanup` 加入 host tools）
- Test: `server/engine_phase_gate_test.go`、`db/task_cleanup_test.go`

**Interfaces:**
- Produces: `func (e *Engine) checkPhasePreconditions(t *Task, intent *db.Node) error`
- Produces: `func (e *Engine) phaseGateEnabled() bool`（setting `phase_preconditions_enabled`，默认 true）
- Produces: `func (d *DB) SetTaskCleanupApproved(taskID int64, approved bool) error`
- Produces: `func (d *DB) ConsumeTaskCleanupApproved(taskID int64) (bool, error)`（原子读+清，审批一次性）
- Produces: host tool `approve_cleanup`（参数 `approved bool`、`reason string`）；绑定 `mainagent`。
- Consumes: `NetworkStore.ActiveAccessExists/ActivePivotExists`（Task 3）、`NodesByIDs`（已有）、`agent.RunInfoFrom(ctx).TaskID`（已有）

- [ ] **Step 1: 写失败测试** —
  - `db/task_cleanup_test.go`：`TestTaskCleanupApprovalOneShot`：`SetTaskCleanupApproved(task,true)` → `Consume` 返回 true；再 `Consume` 返回 false；两个任务互不影响。
  - `server/engine_phase_gate_test.go`：
    - `TestExploitRequiresConfirmedFindingOrObservedFact`：无锚点 → error；锚 finding → nil；锚 inferred fact → error；锚 observed fact → nil。
    - `TestPrivescRequiresActiveAccess`：无 access → error；建 active host_access 且 asset 匹配 → nil。
    - `TestLateralRequiresPivotOrAccess`：无 → error；active pivot → nil。
    - `TestCleanupRequiresHumanAndApproval`：planner origin → error；human origin + 未审批 → error；审批后 → nil；审批后第二次 → error（one-shot）。
    - `TestPhaseGateDisabledSkipsChecks`：setting=false → 全部 nil。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run TestTaskCleanupApprovalOneShot -count=1 && go test ./server/ -run 'TestExploitRequires|TestPrivescRequires|TestLateralRequires|TestCleanupRequires|TestPhaseGateDisabled' -count=1`。
- [ ] **Step 3: 实现** —
  - `db/settings.go`：key `task_cleanup_approved:<taskID>`；`Set` 用 `INSERT ... ON CONFLICT DO UPDATE`；`Consume` 用事务 `SELECT value` + `DELETE`/置 false。
  - `phaseOfIntent` 读 phase；空/`recon`/`vuln_test` 直接 nil。
  - exploit：`NodesByIDs(intent.Payload.parent_ids)`；任一 `KindFinding` 或 `KindFact && payload.confidence=="observed"` 通过。
  - privesc：`ActiveAccessExists(taskID, intent asset_ids)`；intent 无 asset_ids 时 `ActiveAccessExists(taskID,nil)` 表示任一。另允许前置 intent phase=exploit 且 state=done（`NodesByIDs(depends_on)`）。
  - lateral：`ActivePivotExists || ActiveAccessExists`。
  - cleanup：`intent.Origin=="human"`（Task 10 写入）且 `ConsumeTaskCleanupApproved(taskID)` 返回 true。
  - 失败时 `BlockIntentWithReason` + `emitActivity`（Worker `"system"`，Kind `"text"`，Summary 含阶段与原因）。
  - `phase_tools.go` 的 `approve_cleanup` 用 `wrTool`，从 `agent.RunInfoFrom(ctx).TaskID` 取任务；`taskID<=0` 返回错误；成功后返回中文确认。`SeedTool` + `AddAgentToToolBinding("mainagent", ...)`，flag `phase_cleanup_approval_tool_v1`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: 提交** — `git add server/engine_phase_gate.go server/engine.go server/phase_tools.go server/orchestration.go db/settings.go server/engine_phase_gate_test.go db/task_cleanup_test.go && git commit -m "feat(server): 阶段前置条件与一次性清理审批"`。

---

### Task 13: 前端 coverage 图支持分段/跳板/路径

**Files:**
- Modify: `frontend/src/lib/types.ts:445-469`
- Modify: `frontend/src/lib/coverageLayout.ts:13-70`
- Modify: `frontend/src/stores/useCoverageStore.ts:23-85`
- Modify: `frontend/src/components/task/coverage/CoverageGraph.tsx:95-200`
- Modify: `frontend/src/components/task/coverage/NodeDrawer.tsx:61-200`
- Test: `frontend/src/lib/__tests__/coverageLayout.test.ts`、`frontend/src/stores/__tests__/coverage.test.ts`

**Interfaces:**
- Consumes: server `CoverageGraphNode` 新字段（Task 4）
- Produces: `CoverageGraphNode.kind` 联合类型加 `"segment" | "pivot"`；`CoverageGraphEdge.rel?: string`
- Produces: `COVERAGE_KIND_META` 加 `segment`/`pivot` 样式；`computeZone` 对 segment 用 zone、pivot 回退 internal。

- [ ] **Step 1: 写失败测试** —
  - `coverageLayout.test.ts`：`computeZone({kind:"segment", zone:"boundary"})` 返回 boundary；`{kind:"segment", segmentLayer:"internal"}` 返回 internal；`{kind:"pivot"}` 无 zone 返回 internal；`COVERAGE_KINDS` 包含 `segment`/`pivot`。
  - `coverage.test.ts`：`mapCoverageNode` 对 `kind:"segment"`/`"pivot"` 保留；未知 kind 仍回退 endpoint；`mapCoverageEdge` 保留 `rel`。
- [ ] **Step 2: 跑测试确认失败** — `cd frontend && npx vitest run src/lib/__tests__/coverageLayout.test.ts src/stores/__tests__/coverage.test.ts`。
- [ ] **Step 3: 实现** —
  - `types.ts` 扩展联合类型与字段：`segmentId?`、`segmentLayer?`、`segmentLabel?`、`viaPivotId?`、`pivotKind?`、`pivotStatus?`、`accessKind?`、`accessPrivilege?`、`rel?`。
  - `coverageLayout.ts`：`COVERAGE_KINDS` 加两值；`COVERAGE_KIND_META` 加 `segment`（`Network` 图标/青色）、`pivot`（`GitBranch`/紫色）；`computeZone` 的 switch 加 `segment`→`node.zone ?? node.segmentLayer ?? internal`、`pivot`→internal。
  - `useCoverageStore.ts` 的 `RawCoverageNode`/`mapCoverageNode` 映射新字段；`mapCoverageEdge` 映射 `rel`。
  - `CoverageGraph.tsx`：按新 meta 渲染色/图标；`rel` 非空的边用虚线（G6 edge style `lineDash`）。
  - `NodeDrawer.tsx`：`DetailRow` 展示网段 CIDR/标签/layer、pivot kind/status/proxy_url、access kind/privilege；`segment`/`pivot` 的 `meta` 正常显示。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2；再跑 `cd frontend && npx tsc --noEmit`（或 `npm run build` 的 tsc 阶段）。
- [ ] **Step 5: 提交** — `git add frontend/src/lib/types.ts frontend/src/lib/coverageLayout.ts frontend/src/stores/useCoverageStore.ts frontend/src/components/task/coverage/CoverageGraph.tsx frontend/src/components/task/coverage/NodeDrawer.tsx frontend/src/lib/__tests__/coverageLayout.test.ts frontend/src/stores/__tests__/coverage.test.ts && git commit -m "feat(ui): 拓扑图展示网络分段、跳板与可达路径"`。

---

### Task 14: Agent 管理页 MCP 工具级可见性

**Files:**
- Modify: `server/server_mgmt.go`（agent detail/update API）
- Modify: `server/dto.go`（Agent detail DTO）
- Modify: `frontend/src/stores/agents/agentsDomain.ts`（`AgentVisibility` 加 `mcpTools`）
- Modify: `frontend/src/components/agents/AgentEditor.tsx`（MCP 区展开工具清单）
- Test: `server/agent_visibility_api_test.go`、`frontend/src/stores/__tests__/agents/agentsTestUtils.ts` 相关测试

**Interfaces:**
- Consumes: `AgentVisibleMCPTools`/`SetAgentMCPToolVisibility`（Task 8）
- Produces: `GET /api/agents/{key}` 返回 `visibility.mcp_tools: {server_id: string[]}`；`PUT /api/agents/{key}` 接受并保存
- Produces: UI 每个 MCP server 下显示其 `mcp_tools_cache` 工具名复选框

- [ ] **Step 1: 写失败测试** — `server/agent_visibility_api_test.go`：GET 返回工具级清单；PUT 只保存勾选项；未提交的 server 保持旧可见性。
- [ ] **Step 2: 跑测试确认失败** — `go test ./server/ -run TestAgentVisibilityMCPTools -count=1`。
- [ ] **Step 3: 实现** — API/DTO 增加字段；前端 `AgentVisibility` 加 `mcpTools: Record<string, string[]>`；AgentEditor 的 MCP server 行可展开，读取 `mcp_tools_cache`（通过现有 MCP 列表 API 或 agent detail 内联返回），勾选保存。若 MCP 工具列表接口不可用，agent detail 直接返回 `mcp_tools_by_server`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2；前端相关测试 `cd frontend && npx vitest run src/stores/__tests__/agents`。
- [ ] **Step 5: 提交** — `git add server/server_mgmt.go server/dto.go server/agent_visibility_api_test.go frontend/src/stores/agents/agentsDomain.ts frontend/src/components/agents/AgentEditor.tsx && git commit -m "feat(ui): Agent 管理支持 MCP 工具级可见性"`。

---

### Task 15: 回归、文档与手工冒烟

**Files:**
- Modify: `docs/pentest-tools.md`（阶段工具矩阵/网络工具/FRP 协作）
- Modify: `CHANGELOG.md`
- Modify: `README.md`（如涉及代理/网络拓扑说明）
- Test: 全量 `go test ./...`、前端 `npm test`

**Interfaces:**
- Consumes: Tasks 1-14 全部
- Produces: 可执行的冒烟清单（写入 `docs/superpowers/plans/` 或 PR 描述）

- [ ] **Step 1: 跑后端全量测试** — `go test ./... -count=1`；记录失败项，逐个修复或确认是已知 flaky（先跑基线对照）。
- [ ] **Step 2: 跑前端全量测试** — `cd frontend && npm test`；记录失败项。
- [ ] **Step 3: 手工冒烟** — 按 spec §9.3 六条执行；至少验证：
  - Agents 页出现 6 个阶段 agent；
  - 旧任务仍由通用 worker 执行；
  - exploit 无前置被 blocked，补 finding 后可执行；
  - 注册 segment/pivot/access 后拓扑图可见；
  - cleanup planner 创建被拒、审批后由主 agent 创建可执行；
  - 关闭 pivot 后状态更新。
- [ ] **Step 4: 文档** — 更新 `docs/pentest-tools.md` 的阶段 MCP 工具矩阵、网络工具、FRP→pivot 协作；`CHANGELOG.md` 加一条 “阶段智能体与内网资产模型”。
- [ ] **Step 5: 提交** — `git add docs/pentest-tools.md CHANGELOG.md README.md && git commit -m "docs: 阶段智能体与内网资产模型说明"`。

---

## 执行顺序与依赖

```
Task 1 → Task 2 → Task 3 → Task 4 → Task 5
Task 6 → Task 7 → Task 8
Task 9 → Task 10 → Task 11 → Task 12
Task 13（依赖 Task 4）
Task 14（依赖 Task 8）
Task 15（依赖全部）
```

Task 6/9 可与 Task 1-5 并行（不同文件），但建议按顺序串行执行，减少冲突。
