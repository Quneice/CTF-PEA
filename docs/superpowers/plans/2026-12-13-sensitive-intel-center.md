# 敏感信息中心实施计划

**Goal:** 自动/人工收集 JS、流量、工具输出中的敏感信息，集中展示并可确认/忽略。
**Spec:** `docs/superpowers/specs/2026-12-13-sensitive-intel-center-design.md`

## Global Constraints

- 仅本地存储，明文展示；不引入新依赖（标准库 + 现有 yaml/sqlite）。
- 自动扫描不得阻塞任务；每个 job 只入库一次。
- 新文件 gofmt；旧文件只格式化自己改动行，不做整文件重排。
- 前端沿用现有 ResizableTable / Drawer / Zustand / Vitest 约定。

## Task 1: 提取器

**Files:** Create `internal/intel/extract.go`, `internal/intel/extract_test.go`
- 类型常量 + `ValidType` + `NormalizeType` + `NormalizeValue`。
- `Scan(text string) []Finding`，`Finding{Type,Value,Context,SourceURL}`。
- 规则：cloud AK、赋值密钥、JWT、DB URI、手机号、邮箱、身份证（校验位）、银行卡（Luhn）、中文公司名。
- 去重、占位符过滤、条数/长度上限。
- Test: 正例、反例（example/校验失败）、归一化。

## Task 2: jsfinder 内联扫描

**Files:** Modify `internal/pentesttools/tools/pentest/jsfinder.go`, `jsfinder_test.go`
- context 收集器（mutex）；`jsfinderFetch` 扫描响应体。
- `jsfinderRun` 输出 `sensitive_findings` 到 Data。
- Test: 页面/JS 中含密钥时 Data 含 finding；无命中时无字段。

## Task 3: DB 层

**Files:** Modify `db/asset_intel_items.go`, `db/asset_ops_lists.go`, `db/asset_model_migration.go`; Create tests.
- 类型常量/归一/校验；`NormalizeValue` 去重键。
- `RecordGlobalIntelItem`（允许 0/0）、`UpdateAssetIntelItemStatus`、`CompanyIDForHost`。
- `AssetOpsFilter` 增 `IntelType`、`Query`；intel_items 查询支持。
- `IntelTypeCounts`；`intel_ingested_jobs` 表 + `HasIntelJob/MarkIntelJob`。
- Tests: 归一、过滤/计数、状态更新、全局记录、job 幂等。

## Task 4: 服务端采集与 API

**Files:** Create `server/intel_scan.go`, `server/intel_api.go`, `server/intel_scan_test.go`; Modify `server/server.go`, `server/recon_sync.go`, `desktop/boot.go`.
- `StartIntelScan`（10s，游标、开关、互斥）。
- 响应体切分 + 提取 + 入库（company 反查）。
- `reconSyncOnce` 对所有成功 job 做 `ingestJobIntel`（data.sensitive_findings 优先，否则 stdout），job 幂等。
- API：list / patch status / state / rescan。
- Tests: job 提取幂等、body split、API 参数校验。

## Task 5: Agent 工具与阶段绑定

**Files:** Modify `agent/tools_asset_ops.go`, `agent/tools_asset_ops_test.go`, `agent/toolcatalog.go`, `server/phase_agents_seed.go`, `server/phase_agents_seed_test.go`.
- `record_asset_intel.intel_type` 枚举 + user_record 说明。
- recon/vuln_test/exploit 默认绑定两工具；老库一次性迁移 `phase_agents_intel_tools_v1`。
- Tests: schema 枚举、迁移追加且保留已有绑定。

## Task 6: 前端情报页

**Files:** Create `frontend/src/stores/useIntelStore.ts`, `frontend/src/pages/IntelPage.tsx`, `frontend/src/lib/intelTypes.ts`; Modify `frontend/src/lib/api.ts`, `frontend/src/lib/types.ts`, `frontend/src/router/index.tsx`, `frontend/src/layouts/AppLayout.tsx`; Create `frontend/src/pages/__tests__/intelPage.test.tsx`.
- API 封装 + 类型 + 映射。
- 页面：统计卡、筛选、ResizableTable、详情 Drawer、状态操作、CSV、自动扫描开关/回扫。
- 路由 `/intel` + 导航「情报」。
- Test: 渲染、类型筛选、状态更新调用。

## Task 7: 文档与构建

- 更新 `docs/pentest-tools.md`（jsfinder sensitive_findings）与 CHANGELOG。
- `go test ./internal/intel ./internal/pentesttools/... ./db ./agent ./server`；`npm test`；`npm run build`；`wails build`。
