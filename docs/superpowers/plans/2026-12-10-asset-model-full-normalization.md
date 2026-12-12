# CTF-PENTEST 资产模型全量规范化实施计划

**Goal:** 把 CTF-PENTEST 的资产层从单张 `assets` 宽表改成「`assets` 身份根 + 类型明细表 + 攻防卫星表」，补齐状态/活跃度、DNS/TLS、分类、项目上下文、跨域路径、凭据、权限、据点、攻击时间线，同时保持资产 ID、旧 API、旧 AI 工具和现有前端可用。

**Architecture:** `assets` 保留 id/type/company_id/共享标注/热查询投影列；新增 `asset_root_domains`、`asset_subdomains`、`asset_ips`、`asset_services`、`asset_web_pages`、`asset_apis`、`asset_apps` 七张明细表，主键均为 `asset_id`（同一 `assets.id`）。新增 `asset_status(_events)`、`asset_categories(_links)`、`asset_dns_records`、`asset_tls_certificates(_links)`、`task_asset_context`（扩展 `task_asset_links`）、`asset_access_paths(_events)`、`asset_credentials(_usages)`、`asset_privileges`、`asset_footholds`、`asset_attack_steps`、`asset_intel_items`、`asset_tags(_links)`、`asset_relations`、`asset_change_events`、`network_zones`。写入路径同时更新明细表与投影；读取路径保持旧 `Asset` JSON 形状，新增 360 聚合。

**Tech Stack:** Go 1.26、SQLite（modernc.org/sqlite）、Wails 2、net/http、React 18 + Vite + TypeScript + Zustand、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-10-asset-model-full-normalization-design.md`

## Global Constraints

- `assets.id` 不可变；不重新编号；所有明细/卫星表使用 `asset_id INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE`（卫星表可多行）。
- 旧 API 形状不变：`GET /api/assets`、`/api/assets/{id}`、`/assets/tree`、`/assets/counts`、`/assets/probe` 的字段继续存在；新字段可选。
- 旧 AI 工具名/参数不变：`insert_assets`、`list_assets`、`list_network_map`、`register_pivot`、`upsert_host_access`、`record_intelligence`、findings 工具。
- 不覆盖 `agent_prompts` 用户模板，不覆盖 `tools` 表现有绑定；新工具只 seed，新上下文只由代码追加。
- SQLite 迁移必须幂等、分批、可重入；启动迁移入口在 `db/db.go` 的 `withSchemaMigrationLock` 内。
- `assets.type` 在 Phase 0-3 保持旧六类（root_domain/ip/subdomain/app/service/endpoint）；新增 `assets.detail_kind` 表示规范化类型（root_domain/subdomain/ip/service/web_page/api/app）；Phase 4 再切 `type`。
- 旧列保留到 Phase 4；读优先新表，回退旧列。
- 测试命令：`go test ./db ./server ./agent -count=1`；`cd frontend && npx vitest run`；`cd frontend && npm run build`。
- 不新增第三方依赖。

## Review Focus

- 迁移后 `exploration_anchors`、`task_asset_links`、`findings.asset_ids`、`task_intelligence.asset_ids` 引用的 asset id 全部仍有效。
- 每次写入后投影列与明细表一致；回填可重复执行不产生重复明细。
- HTTP service 拆分后 `asset_web_pages.service_asset_id` 与 service 资产不重复、不悬空。
- 旧 `list_assets`/`insert_assets` 的 JSON/Schema 与旧提示词不破坏。
- `agent_prompts`/`tools` 的用户自定义内容不被迁移覆盖。
- `GET /api/assets` 列表/DSL/树/计数/覆盖图在 10 万资产下仍可用。

---

## 文件结构

### 新建（db）

| 文件 | 职责 |
|---|---|
| `db/asset_model_migration.go` | `ensureAssetModelV2`、迁移状态表、启动迁移入口 |
| `db/asset_model_migration_test.go` | 表/列/幂等测试 |
| `db/asset_details.go` | 七张明细表的读写/组装 |
| `db/asset_details_test.go` | 明细表 CRUD/事务测试 |
| `db/asset_status.go` | 当前状态/事件/活跃度 |
| `db/asset_status_test.go` | 状态流转/事件测试 |
| `db/asset_categories.go` | 分类树/关联 |
| `db/asset_categories_test.go` | 分类 CRUD/多对多测试 |
| `db/asset_dns.go` | DNS 记录 |
| `db/asset_dns_test.go` | apex/子域/当前记录唯一 |
| `db/asset_tls.go` | 证书与绑定 |
| `db/asset_tls_test.go` | 指纹/SAN/绑定 |
| `db/asset_access_paths.go` | 跨域/横向路径与状态事件 |
| `db/asset_access_paths_test.go` | 状态流转/链/可用性 |
| `db/asset_credentials.go` | 资产凭据/使用记录（避开现有 `db/credentials.go` 的凭据提取器） |
| `db/asset_credentials_test.go` | 明文/复用/usage |
| `db/asset_privileges.go` | 权限记录 |
| `db/asset_privileges_test.go` | 权限级别/状态 |
| `db/asset_footholds.go` | 据点/维持 |
| `db/asset_footholds_test.go` | 机制/清理 |
| `db/asset_attack_steps.go` | 攻击时间线 |
| `db/asset_attack_steps_test.go` | 步骤/关联 |
| `db/asset_intel_items.go` | 情报条目 |
| `db/asset_intel_items_test.go` | 类型/敏感级/去重 |
| `db/asset_relations.go` | 通用资产关系 |
| `db/asset_relations_test.go` | 关系方向/当前边 |
| `db/asset_backfill.go` | 旧库 → 新表回填/对账 |
| `db/asset_backfill_test.go` | `old_schema.sql` 迁移/幂等/计数 |
| `db/asset_360.go` | `Asset360` 聚合 |
| `db/asset_360_test.go` | 聚合完整性 |
| `db/task_asset_context.go` | 扩展 `task_asset_links` 的上下文读写 |
| `db/task_asset_context_test.go` | 内外网/来源路径 |

### 新建（server）

`server/asset_360.go`、`server/asset_status.go`、`server/asset_categories.go`、`server/asset_dns.go`、`server/asset_tls.go`、`server/asset_access_paths.go`、`server/asset_credentials.go`、`server/asset_privileges.go`、`server/asset_footholds.go`、`server/asset_attack_steps.go`、`server/asset_intel_items.go`、`server/asset_relations.go`、`server/task_asset_context.go` 及对应 `_test.go`。

### 新建（agent）

`agent/tools_asset_ops.go`、`agent/tools_asset_ops_test.go`、`agent/asset_ops_context.go`、`agent/asset_ops_context_test.go`。

### 修改

`db/schema.sql`、`db/db.go`、`db/assets.go`、`db/asset_dsl.go`、`db/asset_tree.go`、`db/assets.go` 的 Asset struct、`db/network.go`、`db/task_assets.go`、`db/schema.sql` 的 findings/companies、`server/server.go`、`server/assets.go`、`server/asset_probe.go`、`agent/tools_insert.go`、`agent/tools_network.go`、`agent/intelligence.go`、`agent/toolcatalog.go`、`agent/planner.go`、`agent/worker.go`、`agent/prompt.go`、`frontend/src/lib/types.ts`、`frontend/src/lib/assetMappers.ts`、`frontend/src/lib/api.ts`、`frontend/src/stores/useAssetsStore.ts`、`frontend/src/pages/AssetsPage.tsx`、`frontend/src/components/asset/*`、`frontend/src/router/index.tsx`、`frontend/src/components/task/tabRegistry.tsx`、`frontend/src/components/task/AssetsTab.tsx`。

---

# Phase 0：Schema、回填、兼容读

## Task 1：迁移状态表与启动入口

**Files:**
- Modify: `db/db.go:227-247`
- Modify: `db/schema.sql`
- Create: `db/asset_model_migration.go`
- Test: `db/asset_model_migration_test.go`

**Interfaces:**
- Produces: `func ensureAssetModelV2(ctx context.Context, e schemaQueryExecer) error`
- Produces: `type AssetModelMigrationState struct { Phase string; Batch int; LastID int64; StartedAt, UpdatedAt string }`
- Produces: `func (d *DB) AssetModelPhase(ctx context.Context) (string, error)`、`func (d *DB) MarkAssetModelPhase(ctx context.Context, phase string, batch int, lastID int64) error`

- [ ] **Step 1: 写失败测试** `TestEnsureAssetModelV2_StateTableAndIdempotent`：用 `Open` 打开 `t.TempDir()` 的 SQLite；断言 `sqlite_master` 有 `asset_model_migration`；调用 `ensureAssetModelV2` 两次均无错；断言 `AssetModelPhase` 初始为 `"pending"`。
- [ ] **Step 2: 运行并确认失败** `go test ./db -run TestEnsureAssetModelV2_StateTableAndIdempotent -count=1`，预期 `undefined: ensureAssetModelV2`。
- [ ] **Step 3: 实现** `db/schema.sql` 增加 `asset_model_migration(phase TEXT PRIMARY KEY, batch INTEGER NOT NULL DEFAULT 0, last_id INTEGER NOT NULL DEFAULT 0, started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`；`db/asset_model_migration.go` 实现 `ensureAssetModelV2` 与状态读写；`db/db.go` 在 `ensureAssetNetworkColumns` 之后、`seedBuiltins` 之前调用。
- [ ] **Step 4: 运行通过** `go test ./db -run TestEnsureAssetModelV2_StateTableAndIdempotent -count=1` 与 `go test ./db -count=1` 全绿。
- [ ] **Step 5: 提交** `git add db/schema.sql db/db.go db/asset_model_migration.go db/asset_model_migration_test.go && git commit -m "feat(db): add asset model v2 migration harness"`

## Task 2：七张类型明细表 + `assets` 投影列

**Files:**
- Modify: `db/schema.sql`
- Modify: `db/asset_model_migration.go`
- Test: `db/asset_model_migration_test.go`

**Interfaces:**
- Produces tables: `asset_root_domains`、`asset_subdomains`、`asset_ips`、`asset_services`、`asset_web_pages`、`asset_apis`、`asset_apps`（列见 spec §3.3；`asset_id` 为 PK/FK）。
- Produces `assets` columns: `detail_kind`、`online_status`、`activity_level`、`activity_score`、`primary_category_id`、`network_position`、`privilege_count`、`foothold_count`、`access_path_count`。

- [ ] **Step 1: 写失败测试** `TestEnsureAssetModelV2_DetailTablesAndProjectionColumns`：断言七张表存在；断言 `assets` 新增九列存在；调用两次 `ensureAssetModelV2` 不报错。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestEnsureAssetModelV2_DetailTablesAndProjectionColumns -count=1`。
- [ ] **Step 3: 实现** 在 `asset_model_migration.go` 内用 `CREATE TABLE IF NOT EXISTS` 建七张明细表与索引；用 `ALTER TABLE assets ADD COLUMN`（先查 `pragma_table_info`）加九列；`asset_id` 全部 `PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE`。
- [ ] **Step 4: 运行通过** 同上测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/schema.sql db/asset_model_migration.go db/asset_model_migration_test.go && git commit -m "feat(db): add normalized asset detail tables and projection columns"`

## Task 3：状态/分类/标签/DNS/TLS/网络域/任务上下文表

**Files:**
- Modify: `db/schema.sql`
- Modify: `db/asset_model_migration.go`
- Test: `db/asset_model_migration_test.go`

**Interfaces:**
- Produces tables: `asset_status`、`asset_status_events`、`asset_categories`、`asset_category_links`、`asset_tags`、`asset_tag_links`、`asset_dns_records`、`asset_tls_certificates`、`asset_tls_links`、`network_zones`，以及 `network_segments.zone_id`、`task_asset_links.network_position/access_path_id/engagement_state/first_seen_at/last_seen_at`。
- 表列以 spec §3.3 为准；`asset_status.asset_id` 为 PK；`asset_dns_records.asset_id` 为 owner（root/sub/ip）。
- `task_asset_links` 使用 `ALTER TABLE ... ADD COLUMN` 幂等补齐。

- [ ] **Step 1: 写失败测试** `TestEnsureAssetModelV2_StatusCategoryDnsTlsTables`：断言表/列存在；断言 `asset_category_links` 复合主键；断言 `asset_dns_records` 当前记录唯一索引；调用两次不报错。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestEnsureAssetModelV2_StatusCategoryDnsTlsTables -count=1`。
- [ ] **Step 3: 实现** 在 `asset_model_migration.go` 创建表/索引/Alter；`asset_status` 初始行不建，读取时缺失返回 unknown；`network_zones` 建完后可把现有 `network_segments.layer` 映射为内置 zone（回填在 Task 8）。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/schema.sql db/asset_model_migration.go db/asset_model_migration_test.go && git commit -m "feat(db): add asset status, categories, dns, tls and task context tables"`

## Task 4：攻防运营表 + findings/companies 扩展

**Files:**
- Modify: `db/schema.sql`
- Modify: `db/asset_model_migration.go`
- Test: `db/asset_model_migration_test.go`

**Interfaces:**
- Produces tables: `asset_access_paths`、`asset_access_path_events`、`asset_credentials`、`asset_credential_usages`、`asset_privileges`、`asset_footholds`、`asset_attack_steps`、`asset_intel_items`、`asset_relations`、`asset_change_events`。
- Produces `findings` columns: `exploit_status TEXT NOT NULL DEFAULT 'not_tested'`、`exploited_at TIMESTAMP`。
- Produces `companies` columns: `org_type`、`industry`、`website`、`address`、`parent_id`、`importance`、`aliases`、`description`。
- FK 约束：`asset_access_paths.task_id → tasks.id`、`asset_credentials.first_task_id → tasks.id`、`asset_privileges.task_id → tasks.id`、`asset_footholds.task_id → tasks.id`、`asset_attack_steps.task_id → tasks.id`；跨表引用 `findings`/`assets` 用 `ON DELETE SET NULL`。

- [ ] **Step 1: 写失败测试** `TestEnsureAssetModelV2_OpsTablesAndFindingsColumns`：断言 10 张表、findings 两列、companies 八列；调用两次不报错。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestEnsureAssetModelV2_OpsTablesAndFindingsColumns -count=1`。
- [ ] **Step 3: 实现** 按 spec §3.3 建表/加列/索引；`asset_credentials.secret_value` 明文 TEXT；`asset_access_paths.status/availability` 带 CHECK；`asset_attack_steps.step_type` 带 CHECK。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/schema.sql db/asset_model_migration.go db/asset_model_migration_test.go && git commit -m "feat(db): add asset ops tables and finding/company extensions"`

## Task 5：回填七张明细表

**Files:**
- Create: `db/asset_backfill.go`
- Test: `db/asset_backfill_test.go`

**Interfaces:**
- Produces: `type AssetBackfillReport struct { Phase string; Processed, Inserted, Skipped, Failed int; LastID int64 }`
- Produces: `func (d *DB) BackfillAssetModelV2(ctx context.Context, batchSize int) (AssetBackfillReport, error)`
- 明细写入函数：`upsertRootDomainDetailTx(tx *sql.Tx, a *Asset) error` 等同族私有函数（每个 type 一个）。

- [ ] **Step 1: 写失败测试** `TestBackfillDetails_PreservesIDsAndIsIdempotent`：用 `db/testdata/old_schema.sql` 建旧库/插入六类资产（含 root/sub/ip/app/http service/endpoint），跑 `BackfillAssetModelV2` 两次；断言各明细行数与资产数一致、`asset_id` 等于旧 id、第二次 `Inserted==0`。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestBackfillDetails_PreservesIDsAndIsIdempotent -count=1`。
- [ ] **Step 3: 实现** `BackfillAssetModelV2` 按 `assets.id > last_id ORDER BY id LIMIT batchSize` 循环；每批一个事务；按 `type/service_type` 写对应明细；更新 `assets.detail_kind`；写 `asset_model_migration`；`record_value` 暂存给 Task 8 的 DNS 回填。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/asset_backfill.go db/asset_backfill_test.go && git commit -m "feat(db): backfill normalized asset detail tables"`

## Task 6：`open_ports` → service 资产；HTTP/API 关联

**Files:**
- Modify: `db/asset_backfill.go`
- Modify: `db/asset_backfill_test.go`
- Modify: `db/assets.go`（新增 `EnsureServiceAsset` 内部函数）

**Interfaces:**
- Produces: `func (s *AssetStore) EnsureServiceAssetForEndpoint(ipAssetID int64, port int, protocol, serviceName string, taskIDs []int64) (int64, error)`
- Produces: service 资产写入 `assets(type='service', detail_kind='service')` + `asset_services`；HTTP 页面写 `asset_web_pages.service_asset_id`；API 写 `asset_apis.service_asset_id/page_asset_id`。
- 迁移状态 phase：`services`。

- [ ] **Step 1: 写失败测试** `TestBackfillServicesFromOpenPorts`：构造 IP 资产 `open_ports=[22,443]`、一个 HTTP service 资产、一个 endpoint；跑回填；断言 2 个 service 资产按 `(ip,port,proto)` 去重、页面/接口 `service_asset_id` 非空、新 service 资产继承 IP 的 `task_asset_links`；第二次回填不新增。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestBackfillServicesFromOpenPorts -count=1`。
- [ ] **Step 3: 实现** 扫描 `assets.open_ports` 与 HTTP service/endpoint 的 host:port；在同一事务中 `INSERT ... ON CONFLICT` 保证唯一；复制任务关联；更新 `asset_web_pages.service_asset_id` / `asset_apis.service_asset_id`。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/asset_backfill.go db/asset_backfill_test.go db/assets.go && git commit -m "feat(db): materialize services from open ports and link pages/apis"`

## Task 7：回填状态/分类/标签/DNS/TLS

**Files:**
- Modify: `db/asset_backfill.go`
- Modify: `db/asset_backfill_test.go`
- Create: `db/asset_status.go` + test、`db/asset_categories.go` + test、`db/asset_dns.go` + test、`db/asset_tls.go` + test

**Interfaces:**
- `func (s *AssetStore) UpsertAssetStatus(in AssetStatusInput) error`
- `func (s *AssetStore) RecordAssetStatusEvent(in AssetStatusEventInput) error`
- `func (s *AssetStore) EnsureDefaultAssetCategories(companyID int64) error`
- `func (s *AssetStore) SetAssetCategories(assetID int64, categoryIDs []int64) error`
- `func (s *AssetStore) UpsertDNSRecord(in DNSRecordInput) (int64, error)`
- `func (s *AssetStore) UpsertTLSCertificate(in TLSCertInput) (int64, error)`

- [ ] **Step 1: 写失败测试** `TestBackfillStatusCategoryDns`：旧资产 `asset_status=alive` + `extra.probe` → `asset_status.online_status='online'` + 一条事件；`subdomain.record_value` → `asset_dns_records`；`assets.tags`/`category` → 分类/标签；第二次回填不重复。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestBackfillStatusCategoryDns -count=1`。
- [ ] **Step 3: 实现** 回填 phase `status`/`categories`/`dns`；默认分类 seed 用 `asset_categories(company_id, code, name)`；DNS 当前记录唯一；TLS 无旧数据时先建表不写行。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/asset_backfill.go db/asset_backfill_test.go db/asset_status.go db/asset_categories.go db/asset_dns.go db/asset_tls.go && git commit -m "feat(db): backfill asset status, categories, tags and dns"`

## Task 8：回填凭据/权限/路径/情报/关系

**Files:**
- Modify: `db/asset_backfill.go`
- Modify: `db/asset_backfill_test.go`
- Create: `db/asset_credentials.go` + test、`db/asset_privileges.go` + test、`db/asset_access_paths.go` + test、`db/asset_footholds.go` + test、`db/asset_attack_steps.go` + test、`db/asset_intel_items.go` + test、`db/asset_relations.go` + test

**Interfaces:**
- `func (s *AssetStore) UpsertAssetCredential(in AssetCredentialInput) (int64, error)`
- `func (s *AssetStore) RecordAssetCredentialUsage(in AssetCredentialUsageInput) error`
- `func (s *AssetStore) UpsertAssetPrivilege(in AssetPrivilegeInput) (int64, error)`
- `func (s *AssetStore) UpsertAssetFoothold(in AssetFootholdInput) (int64, error)`
- `func (s *AssetStore) UpsertAssetAccessPath(in AssetAccessPathInput) (int64, error)`
- `func (s *AssetStore) UpdateAssetAccessPathStatus(id int64, status, availability, reason, source string) error`
- `func (s *AssetStore) RecordAssetAttackStep(in AssetAttackStepInput) (int64, error)`
- `func (s *AssetStore) RecordAssetIntelItem(in AssetIntelItemInput) (int64, error)`
- `func (s *AssetStore) LinkAssetRelation(in AssetRelationInput) (int64, error)`

- [ ] **Step 1: 写失败测试** `TestBackfillOpsObjects`：旧 `assets.auth` → `asset_credentials`；`task_intelligence(kind=credential)` → 凭据；`host_access` → `asset_privileges`；`pivots` → `asset_access_paths`（path_type 映射、status 映射）；`task_intelligence(lead/sensitive_data)` → `asset_intel_items`；`network_paths` 不转攻击路径；第二次回填不重复。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestBackfillOpsObjects -count=1`。
- [ ] **Step 3: 实现** 按 spec §4.1 的回填规则；凭据 company 取自 asset/task；明文 `secret_value`；路径 `pivot_id` 列记录来源；所有插入用 `ON CONFLICT`/存在性守卫；phase 记录。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/asset_backfill.go db/asset_backfill_test.go db/asset_credentials.go db/asset_privileges.go db/asset_access_paths.go db/asset_footholds.go db/asset_attack_steps.go db/asset_intel_items.go db/asset_relations.go && git commit -m "feat(db): backfill credentials, privileges, paths and intel"`

## Task 9：`Asset` DTO、`Asset360` 聚合与 DSL 扩展

**Files:**
- Modify: `db/assets.go`（`Asset` struct、select 列）
- Modify: `db/asset_dsl.go`（known fields）
- Create: `db/asset_360.go`
- Test: `db/asset_360_test.go`、`db/asset_dsl_test.go`

**Interfaces:**
- `Asset` 新增字段：`DetailKind`、`OnlineStatus`、`ActivityLevel`、`ActivityScore`、`PrimaryCategoryID`、`NetworkPosition`、`PrivilegeCount`、`FootholdCount`、`AccessPathCount`（JSON `omitempty`）。
- `type Asset360 struct { Asset *Asset; Details AssetDetails; Status *AssetStatus; Categories []AssetCategory; DNS []AssetDNSRecord; TLS []AssetTLSCertificate; AccessPaths []AssetAccessPath; Privileges []AssetPrivilege; Footholds []AssetFoothold; Intel []AssetIntelItem; AttackSteps []AssetAttackStep; Relations []AssetRelation }`
- `func (s *AssetStore) GetAsset360(id int64) (*Asset360, error)`
- DSL 新字段：`detail_kind`、`online_status`、`activity_level`、`activity_score`、`network_position`、`category`、`category_id`、`access_path_status`、`has_privilege`、`has_foothold`。

- [ ] **Step 1: 写失败测试** `TestAsset360AssemblesAndDSLFields`：插入根+IP+service+status+category+path+privilege；`GetAsset360` 返回全部；`QueryDSL("online_status==online AND has_privilege==true",...)` 命中；旧字段 `domain=`/`service_name=` 仍命中。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestAsset360AssemblesAndDSLFields -count=1`。
- [ ] **Step 3: 实现** `asset_360.go` 组装；`assets.go` select/scan 新列（缺失返回零值）；`asset_dsl.go` 映射投影列/子查询；不改变旧字段语义。
- [ ] **Step 4: 运行通过** 测试 + `go test ./db -count=1`。
- [ ] **Step 5: 提交** `git add db/assets.go db/asset_dsl.go db/asset_360.go db/asset_360_test.go db/asset_dsl_test.go && git commit -m "feat(db): expose asset 360 and status-aware DSL"`

## Task 10：写路径双写（upsert/annotation/probe）

**Files:**
- Modify: `db/assets.go`（`UpsertRootDomain`/`UpsertIP`/`UpsertSubdomain`/`UpsertApp`/`UpsertHTTPService`/`UpsertOtherService`/`UpsertEndpoint`）
- Modify: `db/assets.go`（`UpdateAssetAnnotation`）
- Modify: `server/asset_probe.go`
- Test: `db/assets_test.go`（新增）、`server/asset_probe_test.go`

**Interfaces:**
- 每个 upsert 在同一事务内写 `assets` 根 + 对应明细 + 投影；HTTP service 写 `asset_web_pages` + ensure service；endpoint 写 `asset_apis`。
- `UpdateAssetAnnotation` 的 `AssetStatus` 同时写 `asset_status` + 事件 + 投影。
- probe 结果写 `asset_status`/事件/投影；旧 `extra.probe` 保留。

- [ ] **Step 1: 写失败测试** `TestUpsertWritesDetailAndProjection`：对六类 upsert 各调用一次；断言明细存在、投影列正确、旧字段仍可读；重复 upsert 不重复明细。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestUpsertWritesDetailAndProjection -count=1`；`go test ./server -run TestAssetProbeWritesStatus -count=1`。
- [ ] **Step 3: 实现** 在现有 upsert 的事务内调用 `upsert*DetailTx`；`UpdateAssetAnnotation` 分支写状态；`asset_probe.go` 调用 `UpsertAssetStatus`/`RecordAssetStatusEvent`。
- [ ] **Step 4: 运行通过** 两个测试 + `go test ./db ./server -count=1`。
- [ ] **Step 5: 提交** `git add db/assets.go server/asset_probe.go db/assets_test.go server/asset_probe_test.go && git commit -m "feat(db): dual-write normalized details and status"`

## Task 11：资产 360/状态/分类/DNS/TLS API

**Files:**
- Modify: `server/server.go:993-1008`
- Modify: `server/assets.go`
- Create: `server/asset_360.go`、`server/asset_status.go`、`server/asset_categories.go`、`server/asset_dns.go`、`server/asset_tls.go`、`server/task_asset_context.go` 及对应 `_test.go`

**Interfaces:**
- Routes: `GET /api/assets/{id}/360`、`GET/PUT /api/assets/{id}/status`、`GET /api/assets/{id}/status/events`、`GET/POST/DELETE /api/assets/{id}/categories`、`GET /api/assets/{id}/dns`、`GET /api/assets/{id}/tls`、`GET /api/asset-categories`、`POST /api/asset-categories`、`GET/PATCH /api/tasks/{id}/asset-context`。
- `GET /api/assets` 增加 query 参数：`online_status`、`activity_level`、`category_id`、`network_position`、`access_path_status`、`has_privilege`、`has_foothold`。

- [ ] **Step 1: 写失败测试** `TestAsset360AndStatusRoutes`：`httptest` 起 server；插入资产/状态/分类；断言 360 JSON 含 `asset/status/categories`；PATCH status 成功；旧 `/api/assets?type=ip` 仍返回旧字段。
- [ ] **Step 2: 运行确认失败** `go test ./server -run TestAsset360AndStatusRoutes -count=1`。
- [ ] **Step 3: 实现** handlers 解析路径/JSON；调用 store；错误用现有 `writeErr`；路由注册在 asset system 区块。
- [ ] **Step 4: 运行通过** 测试 + `go test ./server -count=1`。
- [ ] **Step 5: 提交** `git add server/server.go server/assets.go server/asset_*.go server/task_asset_context.go && git commit -m "feat(api): add asset 360, status, category, dns and tls endpoints"`

---

# Phase 1：AI 兼容与工具扩展

## Task 12：`list_assets`/`insert_assets` DTO 扩展（不改契约）

**Files:**
- Modify: `db/assets.go`（`Asset` JSON 已扩展）
- Modify: `agent/tools_insert.go`（`list_assets` 描述/返回、`insert_assets.auth` 双写凭据）
- Test: `agent/tools_asset_ops_test.go`

**Interfaces:**
- `list_assets` 返回的每个资产新增 `detail_kind/online_status/activity_level/activity_score/network_position/privilege_count/foothold_count/access_path_count`。
- `insert_assets` 的 `auth` 仍接受原结构；后端同时写 `asset_credentials`，不改变工具参数。

- [ ] **Step 1: 写失败测试** `TestListAssetsIncludesOpsSummary`：构造带 status/category/privilege 的资产；调用 `list_assets`；断言 JSON 含新字段；旧字段不变。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestListAssetsIncludesOpsSummary -count=1`。
- [ ] **Step 3: 实现** `list_assets` 使用扩展 DTO；`insert_assets` 的 auth 分支调用 `UpsertAssetCredential`；描述中补一句“返回含状态/分类/权限计数”。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent -count=1`。
- [ ] **Step 5: 提交** `git add agent/tools_insert.go agent/tools_asset_ops_test.go && git commit -m "feat(agent): expose asset ops summary in list_assets"`

## Task 13：新增只读 AI 工具

**Files:**
- Create: `agent/tools_asset_ops.go`
- Test: `agent/tools_asset_ops_test.go`

**Interfaces:**
- Tools: `get_asset_360`、`list_asset_status`、`list_status_events`、`list_asset_categories`、`list_access_paths`、`list_access_path_events`、`list_asset_credentials`、`list_asset_privileges`、`list_asset_footholds`、`list_attack_steps`、`list_asset_intel`。
- 每个工具遵循现有 `readTool(name, desc, schema, handler)`；默认限制 `limit<=50`。

- [ ] **Step 1: 写失败测试** `TestAssetOpsReadToolsRegistered`：`NewToolSet` + `WorkerTools()` 包含工具名；调用 `list_access_paths` 返回 JSON；`get_asset_360` 返回 `asset/status`。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestAssetOpsReadToolsRegistered -count=1`。
- [ ] **Step 3: 实现** 每个工具解析 id/limit/status 过滤，调用对应 `AssetStore` 方法；错误用 `actool.Errorf`。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent -count=1`。
- [ ] **Step 5: 提交** `git add agent/tools_asset_ops.go agent/tools_asset_ops_test.go && git commit -m "feat(agent): add read-only asset ops tools"`

## Task 14：新增写回 AI 工具

**Files:**
- Modify: `agent/tools_asset_ops.go`
- Test: `agent/tools_asset_ops_test.go`

**Interfaces:**
- Tools: `upsert_asset_status`、`set_asset_category`、`record_dns_record`、`record_access_path`、`update_access_path_status`、`record_asset_credential`、`record_credential_usage`、`upsert_asset_privilege`、`upsert_asset_foothold`、`record_attack_step`、`record_asset_intel`、`link_asset_relation`。
- 全部要求 `taskID>0` 或显式 `company_id`；写回后 `t.notify()`（与现有写工具一致）。

- [ ] **Step 1: 写失败测试** `TestAssetOpsWriteToolsPersist`：调用 `record_access_path`/`upsert_asset_privilege`/`record_attack_step`；断言 DB 行存在且 `task_id` 正确；`update_access_path_status` 写事件。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestAssetOpsWriteToolsPersist -count=1`。
- [ ] **Step 3: 实现** 每个工具 schema 用 `obj/str/intp/idp`；handler 调用 store；写回后 `t.notify()`；错误返回中文。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent -count=1`。
- [ ] **Step 5: 提交** `git add agent/tools_asset_ops.go agent/tools_asset_ops_test.go && git commit -m "feat(agent): add asset ops write-back tools"`

## Task 15：工具目录/阶段绑定

**Files:**
- Modify: `agent/toolcatalog.go:34-87`
- Modify: `db/tools.go`（仅新增 seed 逻辑，不改现有行）
- Test: `agent/toolcatalog_test.go`、`agent/toolcatalog_phase_test.go`

**Interfaces:**
- `builtinToolsByAgent()` 增加新工具到 `recon`/`vuln_test`/`exploit`/`privesc`/`lateral`/`cleanup`/`planner`/`asset_mapper`（按 spec 4.6 表）。
- 新工具 seed 不覆盖同名现有工具；旧绑定不变。

- [ ] **Step 1: 写失败测试** `TestAssetOpsToolBindings`：断言 `exploit` 含 `record_access_path`/`record_asset_credential`/`upsert_asset_privilege`；`planner` 含 `get_asset_360` 且不含写工具；`recon` 含 `upsert_asset_status`。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestAssetOpsToolBindings -count=1`。
- [ ] **Step 3: 实现** 在 `builtinToolsByAgent` 各阶段切片追加；`BuiltinToolSeeds` 去重合并；不修改 `defaultUnbound`。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent -count=1`。
- [ ] **Step 5: 提交** `git add agent/toolcatalog.go db/tools.go agent/toolcatalog_test.go agent/toolcatalog_phase_test.go && git commit -m "feat(agent): bind asset ops tools by phase"`

## Task 16：`<asset-ops-context>` 与 `AssetSummary` 扩展

**Files:**
- Create: `agent/asset_ops_context.go`
- Modify: `agent/prompt.go`、`agent/planner.go`、`agent/worker.go`、`agent/promptcatalog.go`
- Test: `agent/asset_ops_context_test.go`

**Interfaces:**
- `func (s *Server) assetOpsContextBlock(taskID int64) string`（实现 `agent.AssetOpsContextProvider`）或在 agent 包内取 AssetStore。
- `AssetSummary` 由现有构建逻辑扩展：类型计数 + online/offline/unknown + activity + internal/external + category 分布。
- `<asset-ops-context>` 4KB 封顶，会话内缓存；攻击者可控值用 `reconSafe` 风格折叠。

- [ ] **Step 1: 写失败测试** `TestAssetOpsContextRendersAndCaps`：构造任务/资产/状态/路径；断言块含状态/分类/路径，长度 ≤4096，重复调用字节稳定。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestAssetOpsContextRendersAndCaps -count=1`。
- [ ] **Step 3: 实现** 构建器读取 `ListAssetStatuses`/`ListAssetCategories`/`ListAssetAccessPaths`/`ListAssetPrivileges`；在 planner/worker system prompt 末尾追加；`AssetSummary` 注入新计数；不修改 DB 模板。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent -count=1`。
- [ ] **Step 5: 提交** `git add agent/asset_ops_context.go agent/prompt.go agent/planner.go agent/worker.go agent/promptcatalog.go agent/asset_ops_context_test.go && git commit -m "feat(agent): inject asset ops context into prompts"`

## Task 17：现有网络/情报工具双写

**Files:**
- Modify: `agent/tools_network.go`（`registerPivot`、`upsertHostAccess`）
- Modify: `agent/intelligence.go`（`recordIntelligence`）
- Modify: `db/network.go`（如需要）
- Test: `agent/tools_network_test.go`、`agent/intelligence_test.go`

**Interfaces:**
- `registerPivot` 成功后同时 `UpsertAssetAccessPath`（`path_type` 映射、`pivot_id` 记录）。
- `upsertHostAccess` 成功后同时 `UpsertAssetPrivilege`（account/level/status/evidence）。
- `recordIntelligence(kind=credential)` 同时 `UpsertAssetCredential`；`lead/sensitive_data` 同时 `RecordAssetIntelItem`。

- [ ] **Step 1: 写失败测试** `TestNetworkToolsDualWriteOps`：调用 `registerPivot`/`upsertHostAccess`；断言 `asset_access_paths`/`asset_privileges` 行存在且关联正确；旧 `pivots`/`host_access` 行仍存在。
- [ ] **Step 2: 运行确认失败** `go test ./agent -run TestNetworkToolsDualWriteOps -count=1`。
- [ ] **Step 3: 实现** 在旧 store 写成功后调用新 store；失败只记录 warning，不回滚旧写（保持旧行为）。
- [ ] **Step 4: 运行通过** 测试 + `go test ./agent ./db -count=1`。
- [ ] **Step 5: 提交** `git add agent/tools_network.go agent/intelligence.go db/network.go agent/tools_network_test.go agent/intelligence_test.go && git commit -m "feat(agent): dual-write pivots/access and intelligence/credentials"`

---

# Phase 2：前端页面

## Task 18：类型、映射、API、Store

**Files:**
- Modify: `frontend/src/lib/types.ts`
- Modify: `frontend/src/lib/assetMappers.ts`
- Modify: `frontend/src/lib/api.ts`
- Create: `frontend/src/stores/useAsset360Store.ts`、`useAssetStatusStore.ts`、`useAssetCategoriesStore.ts`、`useAccessPathsStore.ts`、`useAssetCredentialsStore.ts`、`useAssetOpsStore.ts`
- Test: `frontend/src/lib/__tests__/assetMappers.test.ts`、`frontend/src/stores/__tests__/useAsset360Store.test.ts`

**Interfaces:**
- `Asset` 新字段：`detailKind/onlineStatus/activityLevel/activityScore/networkPosition/primaryCategoryId/privilegeCount/footholdCount/accessPathCount`。
- 新类型：`Asset360`、`AssetStatus`、`AssetCategory`、`AccessPath`、`AssetCredential`、`AssetPrivilege`、`AssetFoothold`、`AttackStep`、`AssetIntelItem`。
- API 函数：`getAsset360`、`getAssetStatus`、`putAssetStatus`、`getAssetStatusEvents`、`listAssetCategories`、`setAssetCategories`、`getAssetDNS`、`getAssetTLS`、`listAccessPaths`、`updateAccessPathStatus`、`listAssetCredentials`、`recordCredentialUsage`、`listAssetPrivileges`、`listAssetFootholds`、`listAttackSteps`。

- [ ] **Step 1: 写失败测试** `assetMappers.test.ts` 扩展映射新字段；`useAsset360Store.test.ts` mock `fetch` 返回 360，断言 store 状态。
- [ ] **Step 2: 运行确认失败** `cd frontend && npx vitest run src/lib/__tests__/assetMappers.test.ts src/stores/__tests__/useAsset360Store.test.ts`。
- [ ] **Step 3: 实现** 类型/映射/请求函数/store；store 错误用现有 toast 模式。
- [ ] **Step 4: 运行通过** 同上 + `npm run build`。
- [ ] **Step 5: 提交** `git add frontend/src/lib frontend/src/stores && git commit -m "feat(web): add asset ops types, api and stores"`

## Task 19：AssetsPage 筛选/徽标/列

**Files:**
- Modify: `frontend/src/pages/AssetsPage.tsx`
- Modify: `frontend/src/components/asset/AssetFilterBar.tsx`
- Create: `frontend/src/components/asset/AssetStatusBadge.tsx`
- Test: `frontend/src/pages/__tests__/AssetsPage.test.tsx`、`frontend/src/components/asset/__tests__/AssetStatusBadge.test.tsx`

**Interfaces:**
- `AssetFilters` 增加 `onlineStatus`、`activityLevel`、`categoryId`、`networkPosition`、`accessPathStatus`、`hasPrivilege`、`hasFoothold`；`buildAssetQueryDsl` 映射到 DSL。
- 列表显示状态徽标、分类、内外网、权限/据点计数；旧列保留。

- [ ] **Step 1: 写失败测试** 渲染 `AssetsPage`（mock store）断言状态徽标/新筛选；`AssetStatusBadge` 对 online/offline/unknown 显示不同文本。
- [ ] **Step 2: 运行确认失败** `cd frontend && npx vitest run src/pages/__tests__/AssetsPage.test.tsx src/components/asset/__tests__/AssetStatusBadge.test.tsx`。
- [ ] **Step 3: 实现** 扩展 filter/store/query；徽标组件；列表列按现有 type 分支追加。
- [ ] **Step 4: 运行通过** 同上 + `npm run build`。
- [ ] **Step 5: 提交** `git add frontend/src/pages/AssetsPage.tsx frontend/src/components/asset frontend/src/stores/useAssetsStore.ts && git commit -m "feat(web): surface asset status and ops filters"`

## Task 20：Asset 360 详情抽屉

**Files:**
- Create: `frontend/src/components/asset/Asset360Drawer.tsx`、`AssetStatusPanel.tsx`、`AssetCategoryEditor.tsx`、`DnsTlsPanel.tsx`、`AccessPathPanel.tsx`、`CredentialPanel.tsx`、`PrivilegeFootholdPanel.tsx`、`AttackTimeline.tsx`
- Modify: `frontend/src/pages/AssetsPage.tsx`
- Test: `frontend/src/components/asset/__tests__/Asset360Drawer.test.tsx`

**Interfaces:**
- `Asset360Drawer({ assetId, open, onClose })` 使用 `useAsset360Store`；Tabs：概览/状态/DNS-TLS/分类/路径/凭据权限据点/情报/时间线/关系。
- 状态时间线用 Recharts；路径链用 React Flow / G6；凭据明文展示/复制，沿用现有产品策略。

- [ ] **Step 1: 写失败测试** mock 360 数据；断言各 tab 渲染、状态徽标、路径状态、凭据复制按钮存在。
- [ ] **Step 2: 运行确认失败** `cd frontend && npx vitest run src/components/asset/__tests__/Asset360Drawer.test.tsx`。
- [ ] **Step 3: 实现** Drawer + Tabs + 子面板；空状态/加载/错误；复制用 `navigator.clipboard`。
- [ ] **Step 4: 运行通过** 同上 + `npm run build`。
- [ ] **Step 5: 提交** `git add frontend/src/components/asset && git commit -m "feat(web): add asset 360 operations drawer"`

## Task 21：分类/路径/凭据/权限据点页面

**Files:**
- Create: `frontend/src/pages/AssetCategoriesPage.tsx`、`AccessPathsPage.tsx`、`AssetCredentialsPage.tsx`、`AssetOpsPage.tsx`
- Modify: `frontend/src/router/index.tsx`
- Test: `frontend/src/pages/__tests__/AccessPathsPage.test.tsx`、`AssetCredentialsPage.test.tsx`

**Interfaces:**
- Routes: `/asset-categories`、`/access-paths`、`/asset-credentials`、`/asset-ops`。
- 页面复用 `Asset360Drawer`/`AssetStatusBadge`/`DataTable`（若现有 common 组件可用）。

- [ ] **Step 1: 写失败测试** mock API；断言路径列表状态筛选、凭据搜索/复制、分类树渲染。
- [ ] **Step 2: 运行确认失败** `cd frontend && npx vitest run src/pages/__tests__/AccessPathsPage.test.tsx src/pages/__tests__/AssetCredentialsPage.test.tsx`。
- [ ] **Step 3: 实现** 页面 + 路由 lazy import；错误/空态；权限敏感提示。
- [ ] **Step 4: 运行通过** 同上 + `npm run build`。
- [ ] **Step 5: 提交** `git add frontend/src/pages frontend/src/router/index.tsx && git commit -m "feat(web): add categories, paths, credentials and ops pages"`

## Task 22：任务详情资产上下文/时间线/覆盖图

**Files:**
- Modify: `frontend/src/components/task/tabRegistry.tsx`
- Modify: `frontend/src/components/task/AssetsTab.tsx`
- Create: `frontend/src/components/task/AssetOpsTab.tsx`、`AttackTimelineTab.tsx`
- Modify: `frontend/src/components/task/coverage/*`（着色/边）
- Test: `frontend/src/components/task/__tests__/AssetOpsTab.test.tsx`

**Interfaces:**
- 新 tab：`asset-ops`（路径/权限/据点）、`timeline`（attack_steps）。
- 覆盖图节点按 `online_status/activity_level/network_position` 着色；路径边来自 `asset_access_paths`。

- [ ] **Step 1: 写失败测试** mock 任务资产/路径/权限；断言 tab 渲染与状态徽标；覆盖图节点 props 含 position/status。
- [ ] **Step 2: 运行确认失败** `cd frontend && npx vitest run src/components/task/__tests__/AssetOpsTab.test.tsx`。
- [ ] **Step 3: 实现** 注册 tab；面板复用 Task 20 子组件；覆盖图改色/边。
- [ ] **Step 4: 运行通过** 同上 + `npm run build`。
- [ ] **Step 5: 提交** `git add frontend/src/components/task frontend/src/components/task/tabRegistry.tsx && git commit -m "feat(web): add task asset ops and attack timeline tabs"`

---

# Phase 3：AI 工作流增强

## Task 23：AI 自动分类（可选后台任务）

**Files:**
- Create: `server/asset_auto_classify.go`、`agent/asset_classify_prompt.go`
- Modify: `server/server.go`（`POST /api/assets/auto-classify`）
- Test: `server/asset_auto_classify_test.go`

**Interfaces:**
- `func (s *Server) startAssetAutoClassify(w, r)` 启动后台任务，输入 `asset_ids`/`limit`；输出建议写 `asset_category_links` 或待确认表 `asset_category_suggestions`（新增表，若需要）。
- LLM 调用复用现有 `llmpool`/agent provider；失败不阻塞主流程。

- [ ] **Step 1: 写失败测试** 用 fake LLM 返回分类；断言建议写入/待确认，不覆盖人工分类。
- [ ] **Step 2: 运行确认失败** `go test ./server -run TestAssetAutoClassify -count=1`。
- [ ] **Step 3: 实现** 任务/批量/限流；prompt 只含资产摘要（URL/title/tech），不含敏感凭据。
- [ ] **Step 4: 运行通过** 测试 + `go test ./server -count=1`。
- [ ] **Step 5: 提交** `git add server/asset_auto_classify.go agent/asset_classify_prompt.go server/server.go server/asset_auto_classify_test.go && git commit -m "feat(ai): add asset auto-classification job"`

## Task 24：攻击时间线/报告摘要

**Files:**
- Modify: `server/task_report.go`
- Create: `server/attack_timeline_summary.go`
- Test: `server/attack_timeline_summary_test.go`

**Interfaces:**
- `func (s *Server) buildAttackTimelineMarkdown(taskID int64) (string, error)` 读取 `asset_attack_steps` + findings + paths；接入现有报告生成。
- 不改任务终态逻辑；失败只记录日志。

- [ ] **Step 1: 写失败测试** 构造 attack_steps/findings；断言 markdown 含步骤/路径/权限；空时间线返回空串。
- [ ] **Step 2: 运行确认失败** `go test ./server -run TestAttackTimelineSummary -count=1`。
- [ ] **Step 3: 实现** 拼接现有报告结构；转义攻击者可控值。
- [ ] **Step 4: 运行通过** 测试 + `go test ./server -count=1`。
- [ ] **Step 5: 提交** `git add server/task_report.go server/attack_timeline_summary.go server/attack_timeline_summary_test.go && git commit -m "feat(ai): include attack timeline in task reports"`

---

# Phase 4：清理与收口

## Task 25：DSL 切视图/删除过渡列

**Files:**
- Modify: `db/asset_dsl.go`、`db/assets.go`、`db/schema.sql`
- Test: `db/assets_test.go`、`db/asset_dsl_test.go`

**Interfaces:**
- 新增 `v_asset_search` 视图（或保留投影列）；`QueryDSL` 仍返回旧字段；`assets.type` 切换为 `detail_kind`（含 `web_page`/`api`），前端/AI 兼容别名。
- 删除旧 `open_ports/auth/params/technologies` JSON 前确认无调用方。

- [ ] **Step 1: 写失败测试** `TestAssetSearchViewMatchesLegacyDTO`：同一批资产分别走旧投影与视图，字段一致。
- [ ] **Step 2: 运行确认失败** `go test ./db -run TestAssetSearchViewMatchesLegacyDTO -count=1`。
- [ ] **Step 3: 实现** 视图/查询切换；`type` 枚举扩展与别名；旧列删除用重建表迁移（SQLite）。
- [ ] **Step 4: 运行通过** 全量 `go test ./db ./server ./agent -count=1`。
- [ ] **Step 5: 提交** `git add db && git commit -m "refactor(db): switch DSL to normalized asset view and retire legacy columns"`

## Task 26：性能、回归与文档

**Files:**
- Modify: `db/asset_dsl.go`、`db/asset_tree.go`、`db/asset_backfill.go`（索引/批量）
- Create: `docs/superpowers/specs/2026-12-10-asset-model-rollout.md`（运维说明）
- Test: `db/asset_bench_test.go`（`go test -bench`）

**Interfaces:**
- 基准：10 万资产 `QueryDSL`、`GetAsset360`、`BackfillAssetModelV2`；目标 P95 列表 <200ms、360 <100ms（本地 SQLite）。
- 回归：旧资产页/任务页/覆盖图/AI 工具 smoke。

- [ ] **Step 1: 写基准/回归测试** `BenchmarkAssetDSL100k`、`TestLegacyAssetAPIShape`。
- [ ] **Step 2: 运行基线** `go test ./db -bench BenchmarkAssetDSL100k -benchtime=3x`，记录基线。
- [ ] **Step 3: 优化** 索引/投影/批大小；不改变接口。
- [ ] **Step 4: 运行通过** 基准对比 + `go test ./... -count=1`；前端 `npm test`/`npm run build`。
- [ ] **Step 5: 提交** `git add db docs && git commit -m "perf(db): tune asset queries and document rollout"`

---

## 自检

- **Spec coverage:** 设计文档 §3.3 的表全部落在 Task 2-4；回填 Task 5-8；兼容 Task 9-11；AI Task 12-17；前端 Task 18-22；工作流 Task 23-24；清理 Task 25-26。
- **Step scan:** 每个任务都有失败测试、失败命令、实现点、通过命令、提交；没有“TBD/handle edge cases”式步骤。
- **Type consistency:** `AssetStatus`/`AssetCategory`/`AssetAccessPath`/`AssetCredential`/`AssetPrivilege`/`AssetFoothold`/`AssetAttackStep`/`Asset360` 在 DB/Agent/前端命名一致；表名统一 `asset_` 前缀，避开现有 `db/credentials.go`/`server/credentials.go`。
- **Review Focus:** ID/FK 完整性由 Task 5/6 测试；投影一致性由 Task 10/25；回填幂等由 Task 5-8；AI 兼容由 Task 12-17；提示词保留由 Task 15/16；服务去重由 Task 6。
- **Proportion:** 计划只给签名/测试名/关键列，不写业务实现代码；完整字段见 spec §3.3。

## 执行交接

建议按 Phase 0 → 1 → 2 → 3 → 4 顺序执行，每个 Task 单独提交。Phase 0/1 完成后再开前端，避免 UI 依赖未稳定的 API。

- 如果逐任务执行：使用 `superpowers:executing-plans`。
- 如果希望每个任务独立上下文 + 逐任务评审：使用 `superpowers:subagent-driven-development`（成本更高，适合本计划这种长任务）。
