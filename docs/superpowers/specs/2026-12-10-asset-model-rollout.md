# 资产模型 v2 上线与运维说明（2026-12-10）

## 1. 迁移做了什么

- `assets` 仍是资产身份/归属根表，主键不变；七张明细表以 `asset_id` 为共享主键：
  `asset_root_domains`、`asset_subdomains`、`asset_ips`、`asset_services`、
  `asset_web_pages`、`asset_apis`、`asset_apps`。
- 新增状态/分类/标签/DNS/TLS/网络域、凭据/路径/权限/据点/时间线/情报/关系表。
- `assets` 增加热查询投影列（`detail_kind/online_status/activity_level/activity_score/
  primary_category_id/network_position/privilege_count/foothold_count/access_path_count`）。
- 过渡 JSON 列（`open_ports/auth/params/technologies`）和旧 `assets.type` 保留；
  AI 工具、导入、旧 DSL/DTO 仍在使用，Phase 4 的破坏性删除暂缓。
- 新增 `v_asset_search` 视图（`SELECT * FROM assets`），供后续 DSL 切换与外部只读。

## 2. 启动流程

1. `db.Open` 执行 `applySchema`、`ensureAssetModelV2`（幂等补列/建表/建视图）。
2. `server.New` 后台启动 `startAssetModelBackfills()`：
   details → services → metadata → ops，每阶段按 500 批写入并在
   `asset_model_migration` 记录 `(phase,batch,last_id)`；中断后重启会续跑。
3. 回填是**只增不覆盖**：已有明细/状态/分类不会被人为回填改写。
4. 新写入走双写：upsert/annotation/probe/网络工具/情报工具在同一事务或成功后
   镜像到明细/运营表。

## 3. 新接口

- `GET /api/assets/{id}/360`
- `GET/PUT/PATCH /api/assets/{id}/status`、`GET /api/assets/{id}/status/events`
- `GET/POST/DELETE /api/assets/{id}/categories`、`GET/POST /api/asset-categories`
- `GET /api/assets/{id}/dns`、`GET /api/assets/{id}/tls`
- `GET /api/access-paths`、`PATCH /api/access-paths/{id}/status`
- `GET /api/asset-credentials`、`POST /api/asset-credentials/{id}/usages`
- `GET /api/asset-privileges`、`GET /api/asset-footholds`、`GET /api/attack-steps`
- `GET/PATCH /api/tasks/{id}/asset-context`
- `POST /api/assets/auto-classify`（AI 分类建议，仅写 `asset_category_suggestions`）

## 4. AI 兼容

- `insert_assets` / `list_assets` 参数与工具名不变；`list_assets` 额外返回
  `online_status/activity_level/activity_score/network_position/..._count`。
- 新增只读工具：`get_asset_360`、`list_asset_status`、`list_status_events`、
  `list_asset_categories`、`list_access_paths`、`list_access_path_events`、
  `list_asset_credentials`、`list_asset_privileges`、`list_asset_footholds`、
  `list_attack_steps`、`list_asset_intel`。
- 新增写回工具：状态/分类/DNS/路径/凭据/权限/据点/时间线/情报/关系。
- planner/worker/main-agent 系统提示词末尾追加代码拥有的 `<asset-ops-context>`
  （4KB 封顶、按任务缓存）；`AssetSummary` 变量已填充。
- 阶段绑定见 `agent/toolcatalog.go`；planner/asset_mapper 只拿只读工具。

## 5. 性能基线

本机（Windows 11，i9-14900HX，SQLite WAL）100k 资产、50 行页：

```text
BenchmarkAssetDSL100k-32    3    121348467 ns/op   (~121 ms)
```

低于列表 <200ms 目标；`GetAsset360` 为按主键/外键的常数级查询。

## 6. 回滚

- 回填与双写都是**增量**：旧列/旧表保持可读，回滚代码版本即可回到旧行为。
- 若需彻底恢复：停止服务 → 用升级前备份替换 SQLite 文件 → 启动旧版本。
- 建议升级前执行一次 `VACUUM INTO 'backup.db'` 或复制 `data/*.db`。
- 不要手工删除 `asset_*` 表；旧版本不会读它们，但删除会丢失新模型数据。

## 7. 已知问题

- `server` 全量测试中的 `TestReconContextBlockCachedPerTask` 在基线提交即失败，
  与资产模型无关；另有 norma harness 在测试关闭 DB 时的偶发空指针。
- 过渡列与 `assets.type` 仍是旧值；新类型 `web_page/api` 只在 `detail_kind` 中出现。
