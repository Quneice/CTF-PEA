# CTF-PENTEST 资产模型全量规范化改造设计

| 项 | 内容 |
|---|---|
| 日期 | 2026-12-10 |
| 状态 | 待评审 |
| 目标项目 | `C:\Users\HP\Desktop\CTF-PENTEST` |
| 改造路径 | 全量规范化（共享主键类表继承） |
| 硬约束 | 资产 ID 不变；现有 AI 工具/提示词/探索锚点/覆盖图/漏洞关联不被破坏 |
| 模型来源 | 项目根目录相邻的 35 表资产模型设计（`数据表清单与字段说明.md`），按本工程实际架构做映射 |

---

## 1. 背景与目标

### 1.1 为什么改

CTF-PENTEST 现有资产层是**单张宽表 `assets` + 六类 type + 大量 JSON 列**：

- 资产属性、DNS、端口、HTTP 信息、认证、参数、导入溯源全部挤在一行。
- 内网/攻防对象（segments/pivots/host_access/network_paths）和情报/凭据（task_intelligence）是另一套表，彼此没有统一资产主键。
- 状态只有 `asset_status = alive/offline`，没有在线/活跃度、状态历史。
- 跨域路径、凭据复用、权限、据点、攻击时间线没有一等模型。

新模型把这些问题拆成独立对象。改造目标不是换一套库，而是：

1. **属性全量规范化**：类型属性拆到明细表，宽表不再承载业务字段。
2. **资产身份稳定**：`assets.id` 保持不变，保持探索锚点、覆盖图、findings、task_asset_links、AI 工具和前端路由的可引用性。
3. **补齐攻防运营能力**：资产状态/活跃度、DNS/TLS、分类、项目资产上下文、跨域路径、凭据、权限、据点、攻击时间线。
4. **AI 能力不降级**：现有 `insert_assets` / `list_assets` / `list_network_map` / `upsert_host_access` / `register_pivot` / `record_intelligence` / planner/worker 阶段提示词继续工作；新能力通过新工具和新上下文增量接入。
5. **可回滚、可分期**：旧列保留为过渡投影，迁移幂等，功能开关控制新读写。

### 1.2 非目标

- 不重做授权体系（测试授权由需求方另行设计；现有 `company_scope` / `task_scope` 继续承担范围约束）。
- 不重做探索图引擎、planner/worker 调度、LLM 故障转移。
- 不重做 findings 的复测/文件夹/报告体系；只做字段级扩展。
- 不引入 PostgreSQL；继续 SQLite（modernc.org/sqlite）。
- 不把平台用户/审计表重新引入（与 35 表模型一致）。

---

## 2. 现状与约束

### 2.1 技术栈与入口

| 层 | 现状 |
|---|---|
| 桌面壳 | Wails v2（`wails.json`、`main.go`、`app.go`） |
| 后端 | Go 1.26（`go.mod`），`db` / `server` / `agent` 分包 |
| 数据库 | SQLite（`modernc.org/sqlite`），`db/schema.sql` + 启动时幂等迁移 |
| API | `net/http` 路由（`server/server.go` 中 `mux.HandleFunc("GET /api/...")`） |
| 前端 | React 18 + Vite + TypeScript + Tailwind + Zustand（`frontend/package.json`） |
| 嵌入 | `go:embed` 前端静态资源（`server/webui_embed.go`） |
| AI | planner/worker + 阶段 agent；工具目录/提示词存 DB；LLM profiles + failover |

### 2.2 现有资产与攻防数据

| 对象 | 现有实现 |
|---|---|
| 组织 | `companies`（id/name/nkey/logo），`company_scope` 范围 |
| 项目 | `tasks`（goal/description/status/company_id/coverage 等），`task_scope` |
| 资产 | 单表 `assets`：type ∈ root_domain/ip/subdomain/app/service/endpoint；JSON 列 `open_ports/auth/params/technologies/extra`；`bound_domains/record_type/record_value`；enrichment 列；`tags/importance/asset_status/segment_id/via_pivot_id` |
| 任务关联 | `task_asset_links`（source/source_summary/source_node_id） |
| 内网 | `network_segments`（cidr/label/layer/parent）、`pivots`（tunnel/proxy/target_cidr/status）、`host_access`（kind/privilege/username/credential_ref/pivot/status）、`network_paths`（reaches/via/trusts） |
| 漏洞 | `findings`（task/node/vulnclass/name/severity/status/asset_ids/evidence/dedup_key…）、`finding_retests`、`finding_cases` |
| 情报 | `task_intelligence`（kind=credential/lead/sensitive_data，title/content/evidence/asset_ids） |
| 侦察 | `recon_records`、`recon_tombstones`、侦察工作台 |
| 导入 | `asset_import_batches` + `assets` 批次列 |
| 状态 | `assets.asset_status = alive/offline`；`server/asset_probe.go` 写入 `extra.probe` |

### 2.3 现有 AI 工具链

- Agent：`mainagent`、`planner`、`worker`、`goals`、`auto`、`asset_mapper`、`pentest`、`recon`、`vuln_test`、`exploit`、`privesc`、`lateral`、`cleanup`。
- 工具目录：`agent/toolcatalog.go` 把内置工具 seed 到 `tools` 表；DB 可按 agent 过滤/覆盖描述/schema；`ToolResolve` 运行时生效。
- 资产工具：`insert_assets`（六类资产）、`list_assets`（DSL/按 id）、`list_companies`、`list_network_map`、`register_network_segment`、`register_pivot`、`close_pivot`、`upsert_host_access`、`link_network_path`、`get_recon_results`、`record_intelligence`、findings 工具。
- 上下文：`AssetSummary` 变量、`<recon-context>`、planner 的 `graph_overview`、worker 阶段提示词、task_asset 隔离/共享。
- 提示词存 `agent_prompts`，用户可改；迁移**不得覆盖用户自定义模板**。

### 2.4 前端现状

- `frontend/src/pages/AssetsPage.tsx`：公司页签 + 六类资产页签；DSL 搜索；树/列表；筛选（存活/重要性/公司/安全域/跳板）；批量探活；导入；详情抽屉。
- `components/asset/*`：`AssetDetailSections`（结构化字段/人工标注/来源）、`AssetFilterBar`、`AssetLibraryTree`、`CompanyCard`、`ImportAssetsDrawer`、`ScopeEditDrawer`、`DslSearch`。
- `stores/useAssetsStore.ts`：列表/计数/树/探活/删除/公司；`lib/assetMappers.ts` 把 snake_case 映射成 camelCase。
- 其他：任务覆盖图、探索图、findings、intelligence 面板、recon workbench。
- 路由：`frontend/src/router/index.tsx`，`/assets` 对应 `AssetsPage`。

### 2.5 硬约束

1. **ID 不能断**：`exploration_anchors.asset_id`、`task_asset_links.asset_id`、`findings.asset_ids`（JSON）、`task_intelligence.asset_ids`、前端资产路由、AI 工具的 `asset_ids` 都引用 `assets.id`。
2. **旧 API 不能断**：`GET /api/assets`、`/api/assets/{id}`、`/api/assets/tree`、`/api/assets/counts`、`/api/assets/probe`、导入/公司接口的 JSON 形状需保持可用。
3. **旧 AI 工具不能断**：`insert_assets` 的六类 type 与字段、`list_assets` 的 DSL 字段、`list_network_map` 的返回结构、`upsert_host_access`/`register_pivot` 的语义。
4. **SQLite 限制**：迁移必须幂等、分批；大表回填不能长事务锁库；`DROP COLUMN` 仅在后续阶段。
5. **提示词/工具目录是用户可配置数据**：新增工具可 seed，但不能强制改绑定；提示词只追加代码拥有的上下文块，不覆盖用户模板。

---

## 3. 目标模型

### 3.1 核心决策：共享主键类表继承

全量规范化采用「**资产根 + 类型明细**」：

```
assets（身份/归属/共享标注/热查询投影）
  ├─ asset_root_domains（PK = assets.id）
  ├─ asset_subdomains  （PK = assets.id）
  ├─ asset_ips         （PK = assets.id）
  ├─ asset_services    （PK = assets.id）
  ├─ asset_web_pages   （PK = assets.id）
  ├─ asset_apis        （PK = assets.id）
  └─ asset_apps        （PK = assets.id，扩展类型）
```

- `assets` 不再承载类型业务字段的**真值**，只保留：
  - `id`、`type`、`company_id`、`company_source`；
  - `created_at`、`last_seen`、`updated_at`；
  - 人工共享标注：`note`、`importance`（tags 迁移后仍保留过渡投影）；
  - 热查询投影列（见 3.4）：`domain/root_domain/ip/port/url/service_name/method/status_code/page_title/online_status/activity_level/...`；
  - 过渡兼容列（Phase 4 再清理）：原宽表列保留，写入时与新表同步。
- 明细表主键就是 `assets.id`（`asset_id INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE`）。
- 这样所有旧引用、探索锚点、覆盖图、findings、AI 工具、前端路由的 ID 全部不变；同时类型属性已经规范化。

> 这不是“保留宽表”：宽表列只作为**读模型投影/过渡列**，真值在明细表。Phase 4 可删除旧列，只保留投影。

### 3.2 类型映射

| 现有 `assets.type` | 目标 `type` | 明细表 | 迁移规则 |
|---|---|---|---|
| `root_domain` | `root_domain` | `asset_root_domains` | 直接迁移；`domain/icp` 进明细，`domain` 保留投影 |
| `subdomain` | `subdomain` | `asset_subdomains` + `dns_records` | `domain/root_domain/record_type/record_value` 迁入；每次解析值生成 DNS 记录 |
| `ip` | `ip` | `asset_ips` + `asset_services` | `ip/c_segment/asn/org/os/country/city/banner` 进明细；`open_ports` 拆成 service 资产 |
| `app` | `app`（扩展） | `asset_apps` | 保留现有 app 字段；35 表模型没有 app，作为本工程扩展 |
| `service` + `service_type=http` | `web_page` | `asset_web_pages`（+ `asset_services`） | URL 页面进 `asset_web_pages`；host:port 生成/复用 service 资产 |
| `service` + `service_type=other` | `service` | `asset_services` | port/service_name 进明细 |
| `endpoint` | `api` | `asset_apis` | method/url/params/auth 进明细；保留 `endpoint` 兼容别名 |
| 新增 | `service` | `asset_services` | 从 IP `open_ports` 生成；HTTP 页面/接口的承载服务 |
| 新增 | `web_page` | `asset_web_pages` | 页面/URL |
| 新增 | `api` | `asset_apis` | API 端点 |

**兼容别名**：API/DTO 继续接受 `endpoint`（映射到 `api`）和旧六类 type；前端页签可显示“接口（API）”。数据库 `CHECK` 扩展为新枚举，但读取时兼容旧值。

**service 资产化**：现有 IP 的 `open_ports` 是 JSON，不是资产。全量规范化后：
- 每个 `(ip_asset_id, port, protocol)` 生成一个 `assets` 行（type=`service`）与 `asset_services` 明细；
- 原 IP 的 `task_ids` 复制到新 service 资产（来源 `migration`），探索锚点仍留在 IP；
- HTTP service 资产转为 `web_page` 资产，`asset_web_pages.service_asset_id` 指向对应 service；
- `open_ports` JSON 作为过渡投影保留，Phase 4 删除。

### 3.3 新增/改造表清单

| 领域 | 表 | 说明 |
|---|---|---|
| 组织 | `companies`（改） | 增加 `org_type/industry/website/address/importance/parent_id/aliases/description`；`company_scope` 保留 |
| 项目 | `tasks`（沿用） | 作为“一次行动”；不新增项目表；`task_scope` 保留 |
| 资产根 | `assets`（改） | 身份 + 归属 + 共享标注 + 热查询投影 + 过渡列 |
| 域名 | `asset_root_domains` | 主域名属性（domain/icp/registrar/whois/status/lifecycle） |
| 域名 | `asset_subdomains` | 子域属性（root_domain_asset_id/is_wildcard/is_cdn/status/lifecycle） |
| DNS | `dns_records` | owner_asset_id（root/sub/ip）、record_type/value/priority/ttl/current/时间 |
| 主机 | `asset_ips` | ip/version/segment/zone/asn/isp/geo/cdn/cloud/banner/lifecycle |
| 证书 | `tls_certificates` + `asset_tls_links` | 指纹/SAN/有效期；资产与服务绑定 |
| 服务 | `asset_services` | ip_asset_id/port/protocol/state/service/product/version/banner/tls/cert |
| 页面 | `asset_web_pages` | service_asset_id/url/url_hash/host/port/path/status/title/tech/body_hash |
| 接口 | `asset_apis` | service/page_asset_id/method/path_template/params/auth/schema |
| 应用 | `asset_apps` | 现有 app 字段（bundle/app_name/category/icp/description） |
| 网络域 | `network_zones` + `network_segments.zone_id` | 网络域/安全域；现有 layer/label 迁移为 zone |
| 分类 | `asset_categories` + `asset_category_links` | OA/ERP/网络设备等树；多对多 |
| 项目资产 | `task_asset_context`（或扩展 `task_asset_links`） | network_position、access_path_id、engagement_state、first/last_seen |
| 状态 | `asset_status` + `asset_status_events` | 在线/活跃度当前值 + 历史 |
| 情报 | `intel_items` | 手机号/邮箱/公司/人员/线索/敏感数据；迁移 task_intelligence |
| 凭据 | `credentials` + `credential_usages` | 组织级明文凭据、使用记录；迁移 auth/task_intelligence |
| 权限 | `privileges` | 资产/域级权限；迁移 host_access |
| 据点 | `footholds` | 定时任务/Shell/木马/隧道等维持 |
| 跨域 | `access_paths` + `access_path_status_events` | 外网→内网、内网→内网；迁移 pivots/network_paths 的攻击语义 |
| 时间线 | `attack_steps` | 侦察/初始访问/跨域/横向/提权/维持/清理 |
| 标签 | `tags` + `tag_links` | 迁移 assets.tags/category；保留 JSON 过渡 |
| 关系 | `asset_relations` | resolves_to/cname_to/redirects_to/calls/covers/same_as |
| 变更 | `asset_change_events` | 资产状态/属性变化流水；与 activity 区分 |
| 漏洞 | `findings`（改） | 增加 `exploit_status/exploited_at`；不新建 vulnerabilities 表 |
| 漏洞字典 | `vuln_types`（可选） | 统一分类；Phase 3 |
| 侦察 | `recon_records`（沿用） | 对应 scan_tasks/raw_observations，不新建 |
| 任务目标 | `task_scope`（沿用） | 对应 scan_task_targets 的范围语义（授权另行设计） |

### 3.4 读模型投影（关键性能设计）

SQLite 单机场景下，资产列表/DSL/AI `list_assets` 不应每次 join 七张明细表。`assets` 根保留**热查询投影列**：

- 标识：`domain/root_domain/ip/c_segment/port/url/service_type/service_name/method`
- 展示：`status_code/page_title/content_length/favicon_mmh3/os/country/city/asn/org/banner`
- 筛选：`company_id/segment_id/via_pivot_id/importance/asset_status`
- 新能力：`online_status/activity_level/activity_score/primary_category_id/network_position/privilege_count/foothold_count/access_path_count`
- 过渡 JSON：`open_ports/auth/params/technologies/tags/extra`

写入路径在事务内同时更新明细表与投影列；投影是派生数据，可由回填/一致性任务重建。这样：
- 旧 DSL `db/asset_dsl.go`、`List`/`QueryDSL`、树/计数、前端列表、AI `list_assets` 继续直接查 `assets`；
- 新详情/360/状态历史/路径等查明细表；
- Phase 4 可把 DSL 切到视图，删除旧列。

### 3.5 兼容视图/DTO

- `Asset` Go DTO 保持现有 snake_case JSON 字段；新增字段用 `omitempty`，旧前端不受影响。
- 新增 `Asset360` DTO：根 + 明细 + 状态 + 分类 + 路径 + 权限/据点 + 情报 + 时间线摘要。
- 可选 SQLite 视图 `v_asset_detail`：`assets LEFT JOIN` 各明细表，供新 API/报表使用；列表仍走根投影。
- 旧列与新表冲突时，**新表为准**；旧列仅用于回滚和过渡读。

---

## 4. 后端改造

### 4.1 迁移与建表

1. 在 `db/schema.sql` 增加新表（新库直接建）。
2. 在 `db/migrate.go`（或现有 ensure 迁移）增加 `ensureAssetModelV2`：
   - `ALTER TABLE assets ADD COLUMN` 投影列（幂等）；
   - `CREATE TABLE IF NOT EXISTS` 新表与索引；
   - 创建 `asset_model_migration` 状态表（阶段、批次、计数、校验和）。
3. 回填顺序（每步分批、幂等、可重入）：
   1. 明细表：root_domains / subdomains / ips / apps / services(non-http) / web_pages(http) / apis(endpoint)。
   2. service 资产：从 `open_ports` + HTTP 资产 host:port 生成/复用。
   3. DNS：从 `record_type/record_value` 生成；root_domain 的 apex 记录从现有数据/后续采集生成。
   4. 状态：`asset_status` alive/offline → online/offline；`extra.probe` → 事件。
   5. 分类：内置分类 seed（OA/ERP/CRM/HR/门户/邮件/VPN/网络设备/安全设备/数据库/中间件/云平台/其他）；`assets.category`/tags 转为初始分类或标签。
   6. 凭据：`assets.auth`、`task_intelligence(kind=credential)` → credentials；生成 usage 记录（能定位资产/任务时）。
   7. 权限/据点：`host_access` → privileges；`host_access` 中 shell/web/token 等按规则生成 footholds 候选（人工/AI 复核）。
   8. 跨域：`pivots` → access_paths（path_type 映射 tunnel/proxy/port_forward/reverse_http/socks5）；`network_paths` 保留为网络拓扑，不强行转攻击路径。
   9. 情报：`task_intelligence(lead/sensitive_data)` → intel_items。
   10. 标签/关系：tags/tag_links；DNS/证书生成 resolves_to/covers。
   11. 时间线：可选，从 exploration 节点/facts/findings/activity 生成初始 attack_steps（只读种子，AI 后续补充）。
4. 回填完成后校验：
   - 各类型数量与旧 `assets` 计数对账；
   - 每个资产根恰好有一条对应明细（app/service/web_page/api 的特殊规则除外）；
   - service 资产数 = 唯一 `(ip,port,proto)`；
   - 失败批次记录并重试，不阻塞启动。

### 4.2 写路径

- 所有现有 upsert：
  - `UpsertRootDomain`、`UpsertIP`、`UpsertSubdomain`、`UpsertHTTPService`、`UpsertOtherService`、`UpsertEndpoint`、`UpsertApp`（`db/assets.go`）
  - 统一走新事务：写 `assets` 根 + 对应明细 + 投影列 + 派生关系/状态。
- `insert_assets`（`agent/tools_insert.go`）继续调用这些 upsert；不改变工具名/参数；HTTP service 自动落 `web_page` + `service`。
- `AssetAnnotation`（PATCH `/api/assets/{id}`）：`importance/note/tags` 写根/标签表；`asset_status` 写 `asset_status` + 事件 + 投影。
- `asset_probe`（`server/asset_probe.go`）：写 `asset_status`（online/offline/unknown）、`last_online_at/last_offline_at/last_checked_at`、事件、投影；旧 `asset_status` 字段同步。
- `host_access`/`pivots`/`task_intelligence` 的写入 API/tool 增加双写：
  - `upsert_host_access` → `privileges`（+ 可选 foothold）；
  - `register_pivot` → `access_paths`（link pivot_id）；
  - `record_intelligence` / `insert_assets.auth` → `credentials`/`intel_items`。

### 4.3 读路径

- `GET /api/assets`、`/api/assets/{id}`、`/api/assets/tree`、`/api/assets/counts`：继续读 `assets` 根/投影，字段形状不变；新增摘要字段。
- `GET /api/assets/{id}/360`：组装 `Asset360`（根 + 明细 + 状态 + 分类 + 路径 + 权限/据点 + 情报 + 时间线摘要）。
- DSL（`db/asset_dsl.go`）：旧字段继续映射根投影；新增字段：
  - `online_status`、`activity_level`、`activity_score`
  - `network_position`
  - `category`/`category_id`
  - `access_path_status`
  - `has_privilege`/`has_foothold`
  - `privilege_level`、`foothold_mechanism`
- `list_assets` AI 工具：同一 DTO；摘要字段随资产返回，现有 prompt 不需要改也能看到。

### 4.4 新 API（建议）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/assets/{id}/360` | 资产 360 聚合 |
| GET/PUT | `/api/assets/{id}/status` | 当前在线/活跃度；PUT 人工覆盖 |
| GET | `/api/assets/{id}/status/events` | 状态历史 |
| GET/POST/DELETE | `/api/assets/{id}/categories` | 分类关联 |
| GET | `/api/assets/{id}/dns` | DNS 记录（含 apex/PTR） |
| GET | `/api/assets/{id}/tls` | 证书/SAN |
| GET/POST/PATCH | `/api/asset-categories` | 分类树管理 |
| GET/POST/PATCH | `/api/access-paths` | 跨域路径 CRUD |
| POST | `/api/access-paths/{id}/status` | 状态/可用性流转 |
| GET | `/api/access-paths/{id}/events` | 路径状态历史 |
| GET/POST/PATCH | `/api/credentials` | 凭据库（明文可见/复制） |
| POST | `/api/credentials/{id}/usages` | 记录使用（成功/失败） |
| GET/POST/PATCH | `/api/privileges` | 权限 |
| GET/POST/PATCH | `/api/footholds` | 据点/维持 |
| GET/POST | `/api/attack-steps` | 攻击时间线 |
| GET/POST/PATCH | `/api/intel-items` | 情报条目 |
| GET/POST | `/api/asset-relations` | 资产关系 |
| GET/PATCH | `/api/tasks/{id}/asset-context` | 项目资产上下文（内网标记/来源路径） |

> 路径命名可按现有 server 风格调整；所有写接口沿用现有 `writeErr`/`decode`/权限校验。

### 4.5 新存储层

建议新增文件（与现有 `db/assets.go`、`db/network.go` 并列）：

- `db/asset_details.go`：明细表读写与 360 组装。
- `db/asset_status.go`：状态/事件、活跃度计算。
- `db/asset_categories.go`：分类树/关联。
- `db/dns_records.go`、`db/tls_certs.go`。
- `db/access_paths.go`：路径/状态事件/图。
- `db/credentials.go`：凭据/使用。
- `db/privileges.go`、`db/footholds.go`。
- `db/attack_steps.go`。
- `db/intel_items.go`。
- `db/asset_relations.go`。
- `db/asset_migration.go`：回填/对账。

每个 store 使用 `sql.Tx` 与现有 `AssetStore.RunInTx` 风格；写路径与根投影同事务。

### 4.6 AI 工具改造

**保持不动**：`insert_assets`、`list_assets`、`list_companies`、`list_network_map`、`register_network_segment`、`register_pivot`、`close_pivot`、`upsert_host_access`、`link_network_path`、`get_recon_results`、`record_intelligence`、findings 工具。

**扩展返回**：`list_assets` / `list_network_map` 的 DTO 增加：
- `online_status`、`activity_level`、`activity_score`
- `network_position`、`categories`、`primary_category`
- `privilege_count`、`foothold_count`、`access_path_count`
- `last_online_at`、`last_checked_at`

**新增读工具**：
- `get_asset_360`
- `list_asset_status` / `list_status_events`
- `list_asset_categories`
- `list_access_paths` / `list_access_path_events`
- `list_credentials` / `list_credential_usages`
- `list_privileges` / `list_footholds`
- `list_attack_steps`
- `list_intel_items`

**新增写工具**：
- `upsert_asset_status`（人工/AI 判定在线/活跃度）
- `set_asset_category`
- `record_dns_record`（可选）
- `record_access_path` / `update_access_path_status`
- `record_credential` / `record_credential_usage`
- `upsert_privilege`
- `upsert_foothold`
- `record_attack_step`
- `record_intel_item`
- `link_asset_relation`

**双写工具**：
- `register_pivot` → `access_paths`（path_type 映射，link pivot_id）
- `upsert_host_access` → `privileges`（asset_id/kind/privilege/credential_ref/pivot/status）
- `record_intelligence` / `insert_assets.auth` → `credentials` + `intel_items`

**阶段绑定建议**（写进 `agent/toolcatalog.go` 的默认工具集；DB 仍可覆盖）：

| 阶段 | 新增默认工具 |
|---|---|
| recon | `list_asset_categories`、`upsert_asset_status`、`set_asset_category`、`record_dns_record` |
| vuln_test | `get_asset_360`、`list_access_paths`、`list_privileges`（读） |
| exploit | `record_access_path`、`update_access_path_status`、`record_credential`、`record_credential_usage`、`upsert_privilege`、`upsert_foothold` |
| privesc | `list_credentials`、`upsert_privilege`、`upsert_foothold` |
| lateral | `list_access_paths`、`record_access_path`、`update_access_path_status`、`list_privileges` |
| cleanup | `update_access_path_status`（closed）、`upsert_foothold`（removed）、`record_attack_step` |
| planner | `get_asset_360`、`list_access_paths`、`list_privileges`、`list_attack_steps`（只读） |
| asset_mapper | `list_asset_categories`、`list_access_paths`、`get_asset_360`（只读） |

**提示词**：
- 不改用户自定义模板；新增**代码拥有的上下文块**（类似 `<recon-context>`）：
  - `<asset-ops-context>`：状态/活跃度、分类、内外网、近期路径/权限/据点摘要，4KB 封顶，会话内缓存。
  - 在 planner/worker 的 system prompt 末尾追加，不依赖 DB 模板占位符。
- 扩展 `AssetSummary` 的内容（变量值，不是模板）：按类型计数 + online/offline/unknown + activity + internal/external + category 分布。
- 新工具描述 seed 到 `tools` 表；默认绑定按上表；不覆盖现有工具行。
- 阶段提示词中的“新资产 → insert_assets”保持不变；新增“路径/凭据/权限/据点”指引放在代码拥有的阶段上下文里，避免用户模板需要改。

### 4.7 AI 工作流增强

1. **自动分类**：后台任务（可选）读取未分类资产（URL/title/tech/app_name），调用现有 LLM pool 输出分类建议；写入 `asset_category_links` 前进入“待确认”或直接写（可配置）。前端提供一键“AI 分类”。
2. **状态/活跃度推断**：recon/worker 根据探测结果写 `upsert_asset_status`；probe 仍负责网络层探活；两者都写事件。
3. **路径建议**：planner 读 `list_access_paths` + `list_privileges`，在意图中引用路径；不自动执行。
4. **凭据复用**：exploit/lateral 用 `list_credentials` 检索；使用写 `credential_usages`，成功派生 privilege。
5. **时间线/报告**：任务结束时从 `attack_steps` + findings + paths 生成攻击链摘要，接入现有 `task_reports`。
6. **去重建议**：AI 可建议 `same_as` 关系；不自动合并。

---

## 5. 前端改造

### 5.1 类型与数据层

- 扩展 `frontend/src/lib/types.ts`：
  - `Asset` 增加 `onlineStatus/activityLevel/activityScore/lastOnlineAt/lastCheckedAt/networkPosition/categories/primaryCategory/privilegeCount/footholdCount/accessPathCount`。
  - 新类型：`AssetStatus`、`AssetStatusEvent`、`AssetCategory`、`DnsRecord`、`TlsCertificate`、`AccessPath`、`AccessPathStatusEvent`、`Credential`、`CredentialUsage`、`Privilege`、`Foothold`、`AttackStep`、`IntelItem`、`Asset360`。
- `frontend/src/lib/assetMappers.ts` 补映射；旧字段保持。
- 新 store（Zustand）：
  - `useAssetStatusStore`
  - `useAssetCategoriesStore`
  - `useAccessPathsStore`
  - `useCredentialsStore`
  - `usePrivilegesStore`
  - `useFootholdsStore`
  - `useAttackStepsStore`
  - `useAsset360Store`（详情聚合）
- `lib/api.ts` 增加对应请求函数。

### 5.2 AssetsPage 改造

- 页签：保留公司 + 六类资产；新增/重命名：
  - `web_page`（页面，原 HTTP service）
  - `api`（接口，原 endpoint）
  - `service`（非 HTTP 服务）
  - `app` 保留
  - 兼容旧 `endpoint` 路由参数。
- 筛选条（`AssetFilterBar`）新增：
  - 在线状态：online/offline/unknown
  - 活跃度：high/medium/low/dormant
  - 分类（asset category 树选择）
  - 网络位置：external/dmz/internal
  - 跨域可用性：available/unavailable/unknown
  - 有权限/有据点开关
- 列：
  - 状态徽标（online 绿 / offline 灰 / unknown 黄 + activity）
  - 分类徽标
  - 内外网徽标
  - 最近探测时间
  - 权限/据点数量徽标
  - 原有类型专属列保留
- 批量操作：
  - 探活（现有，写入新 status/events）
  - 刷新状态
  - 设置分类
  - AI 分类（调用后台任务）
- 详情抽屉新增 Tabs：
  1. 概览（现有结构化字段 + 状态/活跃度摘要）
  2. 状态与活跃度（时间线图 + 事件表 + last online/offline/checked）
  3. DNS / 证书（apex/子域/PTR、TLS SAN）
  4. 分类（树/多选）
  5. 跨域路径（入/出路径、状态、可用性、历史）
  6. 凭据 / 权限 / 据点（明文可见/复制、使用记录、清理状态）
  7. 情报（扩展现有 IntelligencePanel：intel_items）
  8. 攻击时间线（attack_steps）
  9. 关系（asset_relations）
- 组件拆分：
  - `AssetStatusBadge`、`AssetStatusPanel`、`AssetStatusTimeline`
  - `AssetCategoryEditor`
  - `DnsTlsPanel`
  - `AccessPathList` / `AccessPathGraph`
  - `CredentialPanel` / `PrivilegePanel` / `FootholdPanel`
  - `AttackTimeline`
  - `Asset360Drawer`（替换/扩展现有 detail Drawer）

### 5.3 新页面/路由

| 路由 | 页面 | 说明 |
|---|---|---|
| `/asset-categories` | 分类管理 | 树形 CRUD、内置分类、批量绑定 |
| `/access-paths` | 跨域路径 | 列表 + 状态筛选 + 路径链图；详情含状态历史、关联资产/漏洞/凭据 |
| `/credentials` | 凭据库 | 组织级检索（账号/域/指纹/资产）、明文查看/复制、使用记录、派生权限 |
| `/privileges` | 权限与据点 | 项目维度列表；权限级别、状态、据点机制、清理 |
| `/asset-ops`（可选） | 资产态势 | 状态/活跃度/内外网/分类统计看板 |

任务详情（`TaskDetailPage`）新增：
- 资产上下文面板：`task_asset_context`（internal/external、来源路径、engagement_state）。
- 跨域路径 / 权限 / 据点面板。
- 攻击时间线 Tab。
- 覆盖图节点按 online/activity/network_position 着色；路径边用 `access_paths`。

### 5.4 兼容与体验

- 旧页面/字段继续工作；新字段通过 feature flag `assetModelV2` 控制显示。
- 状态徽标统一：online 绿、offline 灰、unknown 黄；活跃度 high/medium/low/dormant 用不同色阶。
- 敏感数据：沿用现有“凭据/敏感数据直接展示”的产品策略；新凭据库提供复制/使用记录；查看/复制走审计（若现有审计可用）。
- 空状态：无分类/无路径时展示 AI 建议按钮（“让 AI 梳理分类/路径”），但不自动执行。
- 图：复用 `@antv/g6` / `@xyflow/react`；新增 `AccessPathGraph`；不要重写探索图。

---

## 6. AI 集成与兼容

### 6.1 兼容原则

1. **工具名/参数不变**：`insert_assets`、`list_assets` 等继续可用；新增字段可选。
2. **ID 不变**：AI 持有的 asset_id 在规范化后仍指向同一 `assets.id`。
3. **旧提示词不失效**：`AssetSummary` 只增内容；新上下文块由代码追加；DB 用户模板不覆盖。
4. **旧工具绑定不强制改**：新工具 seed 默认绑定，但 `tools` 表现有行不被覆盖；用户可在 UI 调整。
5. **任务隔离/共享**：沿用 `task_asset_links` / `share_global_assets`；新表继承同一可见性。

### 6.2 上下文注入

- `AssetSummary`：
  - 现有：类型计数。
  - 新增：online/offline/unknown、activity 分布、internal/external、category 分布、凭证/权限/据点计数。
  - 500 字符上限（`MaxTaskAssetSummaryRunes`）内做压缩。
- `<asset-ops-context>`：
  - 当前任务关联资产的 Top N（按重要性/活跃度）状态、分类、最近路径、权限、据点。
  - 4KB 上限；会话内缓存；攻击者可控值做换行折叠/截断（复用 `reconSafe` 思路）。
- `<recon-context>`：保持现有；可追加状态/活跃度行（可选）。
- planner：在现有 `graph_overview` 之外，新增路径/权限摘要；不改变现有意图结构。

### 6.3 工具与阶段

按 4.6 的阶段绑定表执行。新增工具遵循现有 `writeTool`/`readTool` 规范；输入 schema 用现有 `obj/str/intp/idp` helper；默认只读工具给 planner/asset_mapper，写工具给 exploit/privesc/lateral/cleanup。

### 6.4 AI 工作流（保持“和之前一样”）

- 现有 planner/worker 循环不变；新能力只是多了可读写对象。
- 阶段提示词仍按 recon → vuln_test → exploit → privesc → lateral → cleanup 流转；新工具不改变阶段推进逻辑。
- 所有 AI 写回仍要求证据/confidence；`attack_steps` 由 worker 记录、planner 读取，不自动执行。
- 自动分类/路径建议/时间线摘要作为可选后台任务，不阻塞主探索循环；可通过设置开关。

---

## 7. 分期实施

### Phase 0：Schema 与兼容层（无行为变化）

- 新表/明细表/投影列/索引/迁移状态表。
- 回填脚本与对账；旧库迁移测试。
- `Asset` DTO 增加可选字段；`GET /api/assets` 形状不变。
- 验收：启动幂等；100k 资产迁移可重入；旧测试全绿；新旧计数对账通过。

### Phase 1：写路径规范化 + 读路径兼容

- 所有 upsert 写根 + 明细 + 投影；`insert_assets` 不变。
- 旧 API/DSL/树/计数/前端继续工作。
- `list_assets` 返回新摘要字段。
- 验收：旧 AI 工具回归；findings/探索锚点/覆盖图无变化；写入后明细与投影一致。

### Phase 2：新能力后端 + AI 读写工具

- 状态/事件、分类、DNS/TLS、项目上下文、路径/事件、凭据/使用、权限、据点、时间线、情报、关系 API。
- 新 AI 工具 seed + 阶段绑定 + `<asset-ops-context>`。
- `register_pivot`/`upsert_host_access`/`record_intelligence` 双写。
- 验收：AI 可在 exploit/lateral 记录路径/凭据/权限，planner 可读；旧工具绑定不受影响。

### Phase 3：前端页面与 AI 工作流

- AssetsPage 筛选/徽标/详情 Tabs；新页面（分类/路径/凭据/权限据点）；任务详情时间线。
- AI 自动分类、路径建议、时间线/报告摘要（可选开关）。
- 验收：手动测试路径完整（状态→路径→凭据→权限→据点→时间线）；前端测试通过。

### Phase 4：清理与收口

- DSL/列表切视图或保留投影；删除过渡列（SQLite `DROP COLUMN` 或重建表）。
- 迁移 `task_intelligence`/`host_access`/`pivots` 旧表为只读/视图；保留兼容 API。
- 性能与索引优化；文档更新。
- 验收：旧列不再被读写；备份/恢复验证。

---

## 8. 测试与上线

### 8.1 测试

- **迁移测试**：用 `db/testdata/old_schema.sql` 建旧库，跑全量迁移；重复执行幂等；计数对账。
- **Store 测试**：每个新 store 的 CRUD/事务/唯一键/状态事件。
- **API 测试**：旧 `/api/assets` 形状；新 `/api/assets/{id}/360`、路径/凭据/权限；错误码。
- **AI 工具测试**：`insert_assets`/`list_assets` 回归；新工具 schema/权限；阶段绑定；prompt 渲染（`{{.AssetSummary}}` 不破坏）。
- **前端**：Vitest 组件测试（现有 `frontend/src/__tests__` 风格）；资产页筛选/详情 Tabs；mappers。
- **性能**：10 万资产列表/DSL/迁移/360 聚合；SQLite WAL 下并发探活。

### 8.2 上线与回滚

- 迁移前自动备份 SQLite 文件（或 `VACUUM INTO`）。
- `asset_model_migration` 记录阶段；失败可停在 Phase 0/1。
- Feature flag `assetModelV2` 控制新 API/UI/AI 工具可见性。
- 旧列保留至 Phase 4；回滚只需关闭新读路径，旧 API 仍可用。
- 日志记录迁移批次、冲突、对账差异；不静默丢数据。

---

## 9. 风险与需要确认的决策

### 9.1 主要风险

| 风险 | 缓解 |
|---|---|
| 全量规范化改动面大 | 共享主键 + 投影列 + 分期；旧 API/工具不变 |
| `open_ports` 资产化产生大量新资产 | 分批、按 `(ip,port,proto)` 去重；只迁移 open/open_filtered；复制任务关联 |
| HTTP service → web_page + service 双资产 | 明确映射规则；页面资产保留原 ID，service 新 ID；关系表记录 |
| 投影列与明细不一致 | 同事务写；一致性任务重建；对账 |
| SQLite 回填锁库 | 分批事务；启动迁移限速；进度日志 |
| 提示词/工具绑定被覆盖 | 只 seed 新工具；不改现有行；代码上下文块 |
| 凭据明文 | 延续现有产品策略；访问控制/审计；`credential_ref` 仍可用于外部引用 |
| 任务范围/授权 | 新对象继续受 `task_scope`/`company_scope` 约束；不新增授权表 |

### 9.2 需要确认的决策

1. **service 资产化**：是否按 `open_ports` 生成独立 service 资产（推荐是，符合全量规范化；否则 service 仍是 IP 的 JSON 子项）。
2. **HTTP service 拆分**：HTTP 服务资产是否转为 `web_page` + 关联 `service`（推荐是）。
3. **app 类型**：新 35 表没有 app；保留 `asset_apps` 扩展（推荐是），或映射为 web_page/分类。
4. **凭据存储**：沿用此前“明文可见、可复用”的决策；是否加 `storage_mode` 预留加密。
5. **旧 `task_intelligence`**：迁移到 `intel_items` 后是否保留旧表作为兼容视图，还是 Phase 4 删除。
6. **提示词策略**：新增上下文块 + seed 新工具描述；是否允许 AI 自动写分类/状态（默认建议“建议/待确认”，人工确认后落库）。

---

## 10. 结论

- 采用**全量规范化 + 共享主键类表继承**：`assets` 只保留身份/归属/共享标注/热查询投影，类型属性全部进明细表；ID 不变，旧 AI/探索/覆盖图/前端兼容。
- 新能力按“状态与活跃度、DNS/TLS、分类、项目上下文、路径、凭据/权限/据点、时间线”七块增量接入；每块都有 API、AI 工具、前端面板。
- 分期推进：Phase 0-1 先保证 schema/写读兼容，Phase 2-3 才是新能力与 UI/AI 工作流，Phase 4 清理旧列。
- 该设计不改变现有 planner/worker 主循环和工具契约，AI 能力是“增强”而不是“重写”。
