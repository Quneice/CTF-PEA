# 资产信息增强与网络空间搜索引擎导入设计

日期:2026-12-03
状态:待批准

## 1. 意图与为什么

现状:

- 资产库(`assets` 表)已有 6 类资产、公司归属(ICP 自动 + 显式)、DSL 搜索,但:
  - `extra` JSONB 列没有任何写入方(UI 详情抽屉也不展示),搜索引擎数据里高价值的结构化信息(OS/地理位置/ASN/运营商/Banner/证书)无处安放;
  - 没有人工标注能力(备注/标签/重要性/存活状态),资产库只能被动积累,无法人工研判沉淀;
  - 资产没有来源追踪——哪条数据是哪次导入/哪个任务产生的,无法回答,也无法按批次回滚。
- 网络空间搜索引擎(FOFA/Hunter/Quake/Shodan)完全未接入:既不能在应用内查询,也不能导入平台导出的数据文件。公网资产测绘信息是渗透测试信息收集的主要来源之一,现在只能人工复制粘贴。

目标形态:资产库成为可积累、可标注、可追溯的目标知识库;搜索引擎数据一键查询→预览→入库,或上传平台导出文件批量导入;每条资产知道自己的来源与批次,批次可整体回滚。

## 2. 已确认的决策(与用户对齐)

| # | 决策点 | 结论 |
| --- | --- | --- |
| 1 | 接入方式 | **API 直连 + 文件导入两者都要**(API 为主,文件兜底离线/无 key 场景) |
| 2 | 平台范围 | **FOFA、Hunter 鹰图、360 Quake、Shodan** 四家(架构留 adapter 接口可扩展) |
| 3 | 「更多信息」 | **结构化扩展字段 + 人工标注 + 来源批次追踪** 三项全做 |
| 4 | 入库方式 | **预览确认后入库**(查询/解析结果先进预览,勾选后写库,比对库内已存在资产) |

## 3. 目标

- **G1 结构化扩展字段**:资产新增 OS、国家、城市、ASN、组织/运营商、Banner 六个正式列;证书、JARM、favicon 变体、引擎原始字段等长尾信息进 `extra`;详情抽屉分区展示;DSL 可搜索。
- **G2 人工标注**:资产可编辑备注(note)、标签(tags)、重要性(importance:high/medium/low)、存活状态(status:alive/offline);详情抽屉内编辑,DSL 可搜索。
- **G3 来源与批次**:每条资产记录 `source_type`(engine/file/agent/manual)与 `source_detail`(引擎名/查询语句/文件名);导入以批次为单位,记录统计(新建/更新/失败),**可整批回滚**(仅删除该批新建且之后未被任务/批次/人工再触碰的资产,其余保留并报 skipped 数)。
- **G4 API 直连查询**:设置页配置四平台凭据(含连通性测试);资产页「导入资产」抽屉里输入查询语法(或域名/IP 简单模式自动生成各平台语法)→ 查询 → 预览表格(带"库内已存在"标记)→ 勾选入库。
- **G5 文件导入**:上传平台导出文件(FOFA/Hunter/Quake/Shodan 的 xlsx/csv/json 导出格式)→ 解析 → 同一预览流程入库。
- **G6 引擎记录→资产映射**:一条引擎记录按现有管线展开为 service + ip + subdomain/root_domain 资产,ICP 字段自动参与公司归属,不另造归属逻辑。

## 4. 非目标

- 不做引擎结果→AI 提示词自动注入(`insert_assets` agent 工具已可让 AI 登记资产)。
- 不做跨平台查询语法自动翻译(高级语法透传;只做域名/IP 简单模式生成)。
- 不做定时自动同步引擎数据(手动查询导入;定时任务留后续)。
- 不改 `recon_records` 与 `assets` 的既有边界(写回留作独立决策,见 2026-12-02 侦察工作台设计 §4)。
- ZoomEye/Censys 不在本期(adapter 接口已留扩展位)。

## 5. 反目标(红线)

- **API 凭据安全**:引擎 key/token 只存本地 `settings` 表;不出现在日志、不进 AI 上下文、GET 响应脱敏(只回 `configured` 标志 + 末 4 位);文件导入内容与引擎响应不落 stdout。
- **导入体积上限**:单条记录 Banner 截断 2KB、`extra` 序列化 cap 8KB;单次预览 cap 1000 条、单批导入 cap 2000 条;文件解析 cap 20MB。
- **导入不触发副作用**:入库只走资产 upsert 管线,不自动发起任务/扫描/通知。
- **回滚安全**:回滚只删「创建后未被再触碰」的行——`created_by_batch=?` 且 `batch_id=created_by_batch` 且 `task_ids='[]'` 且无人工标注(四个守卫条件全部命中才删);被任务认领、被后续批次更新或人工标注过的行保留并在响应中报告 `skipped` 数。
- 引擎查询/文件解析任何故障不得影响资产页与任务运行。

## 6. 约束

- **SQLite 迁移模式**:`schema.sql` 幂等执行(`CREATE TABLE IF NOT EXISTS`)+ 显式 `ensure*Columns(conn)` 做 `ALTER TABLE ADD COLUMN`(`db/db.go:227-238` 的 `ensureFindingQualityColumns` 模式);`assets` 新列照此办理。
- **DSL 列名是白名单插值**:`knownStringFields` 等映射的列名直接拼进 SQL(`db/asset_dsl.go:366`),映射值可以扩展为 `json_extract(extra,'$.x')` 表达式;用户输入始终走占位参数,不拼值。
- **归属复用**:引擎数据的 ICP/域名/IP 归属必须走现有 `resolveCompanyWithICP` + upsert 管线 side effects(`db/assets.go`),导入代码不得自己写归属 SQL。
- **出网通道**:引擎 API 请求复用现有出口代理配置(设置页代理池);直连/代理行为与 web-search 测试端点保持一致口径。
- **前端类型**:`Asset` 已有 `extra?: Record<string, unknown>`(`frontend/src/lib/types.ts:315`),直接消费;新增列补进接口定义。

## 7. 方案与取舍

### 7.1 结构化字段:新列 vs 全进 extra(关键分叉)

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) 全部进 `extra` JSONB | 零迁移成本 | DSL 检索走 `json_extract` 全表扫、无法建索引;国家/ASN 这类高频过滤条件代价大;UI 渲染与字段语义不明确 |
| (b) **高频字段升级为列,长尾进 extra(选定)** | `os/country/city/asn/org/banner` 6 个正式列(可索引、可 DSL、可裸词全文);证书/JARM/favicon 变体/协议/首次收录时间/引擎原始字段进 `extra` | 迁移一次 6 列;字段语义清晰;`extra.<key>` DSL 兜底任意键查询 |
| (c) 拆宽表/子表 | 每类资产独立扩展表 | 6 类型共享一表是既有架构,拆表动静过大,否 |

### 7.2 引擎凭据存储

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) **`settings` KV 存 JSON(选定)** | 复用 `db/settings.go` 的 KV,新 key `search_engines_credentials` | 零新表;与 basic-auth/web-search 配置同模式;GET 脱敏由 API 层做 |
| (b) 独立凭据表 | 每引擎一行 | 凭据量小(4 条),独立表过度设计 |

### 7.3 引擎接入架构

统一 adapter 接口,每平台一个实现:

```go
// db/ 或独立 package:internal/assetimport(实现者定夺,倾向 server 旁路 package)
type EngineAdapter interface {
    Name() string                       // fofa | hunter | quake | shodan
    Search(ctx context.Context, cfg Credentials, query string, page, size int) (SearchResult, error)
}
type SearchResult struct {
    Total  int64
    Records []EngineRecord   // 归一化
}
```

- 查询语法**透传**(各平台语法差异大,翻译是兔子洞);前端提供**简单模式**:输入域名/IP → 生成该平台等价查询(如 FOFA `domain="example.com"`、Shodan `hostname:example.com`)。
- 归一化结构 `EngineRecord`(IP/Port/Protocol/Domain/Title/StatusCode/Server/Banner/OS/Geo/ASN/Org/ICP/Technologies/Favicon/Extra/FirstSeen…),字段映射见 §9。
- 预览不落库:`POST …/search` 只返回归一化结果;入库走独立的 import 端点,携带预览时用户勾选的 records。

### 7.4 批次回滚语义

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) 按时间窗删 | 记录批次时间,回滚删 `created_at` 落窗内的行 | 时钟/乱序敏感,误删风险 |
| (b) **`created_by_batch` 单列 + 再触碰守卫(选定)** | 行首次 INSERT 时写入批次 key,UPDATE 不改;回滚只删「创建后未被再触碰」的行 | 见下方守卫条件 |

**Builder check 揭示的坑**(已裁决):引擎导入一条记录经管线 side effects 会同时创建 subdomain + root_domain + IP 多行;若后续任务给这些行合并了端口/绑定域/task_ids,无守卫的 `DELETE WHERE created_by_batch=?` 会连带删掉任务写入的数据(以及 exploration_anchors 级联)。因此:

- **守卫条件**(全部命中才删):`created_by_batch=?` **AND** `batch_id=created_by_batch`(未被后续批次触碰)**AND** `task_ids='[]'`(未被任务认领)**AND** `note='' AND tags='[]' AND importance='' AND asset_status=''`(未被人工标注);守卫未命中的行计入响应的 `skipped`。
- **side effect 传播**:管线内部调用的 `Req`(linkHostAssets、UpsertSubdomain→UpsertIP 等,`db/assets.go:449-475, 753-770, 883-896`)补传 BatchKey/Source 字段,保证 side effect 创建的行也带批次;配合守卫,任务触碰过的行回滚时自然保留。

### 7.5 文件解析格式

| 格式 | 决定 |
| --- | --- |
| CSV / JSON | Go 标准库/内置编码处理直接解析;FOFA csv(GB18030 需探测)、Quake/Shodan json |
| xlsx | 引入 `github.com/xiesei? no—excelize`(纯 Go、广泛使用):FOFA/Hunter 批量导出默认 xlsx,不引入则国内主流平台体验残缺 |

自动格式探测:按扩展名 + 内容嗅探(列头/JSON 结构)识别引擎格式;识别失败时用户手选引擎格式。

## 8. 数据模型

`db/schema.sql` 追加 + `db/db.go` 迁移函数 `ensureAssetImportColumns`:

```sql
-- assets 新列(全部可空,旧库 ALTER 补齐)
ALTER TABLE assets ADD COLUMN os            TEXT;  -- 操作系统
ALTER TABLE assets ADD COLUMN country       TEXT;
ALTER TABLE assets ADD COLUMN city          TEXT;
ALTER TABLE assets ADD COLUMN asn           TEXT;  -- 自治系统号,文本(引擎返回形态不一)
ALTER TABLE assets ADD COLUMN org           TEXT;  -- ASN 组织/运营商
ALTER TABLE assets ADD COLUMN banner        TEXT;  -- 服务 Banner,截断 2KB
ALTER TABLE assets ADD COLUMN note          TEXT NOT NULL DEFAULT '';   -- 人工备注
ALTER TABLE assets ADD COLUMN tags          TEXT NOT NULL DEFAULT '[]'; -- JSON TEXT[]
ALTER TABLE assets ADD COLUMN importance    TEXT NOT NULL DEFAULT '';   -- high|medium|low|''
ALTER TABLE assets ADD COLUMN asset_status  TEXT NOT NULL DEFAULT '';   -- alive|offline|''(避开 SQL 关键字 status)
ALTER TABLE assets ADD COLUMN source_type   TEXT NOT NULL DEFAULT '';   -- engine|file|agent|manual|''
ALTER TABLE assets ADD COLUMN source_detail TEXT NOT NULL DEFAULT '{}'; -- JSON {engine,query,file,...}
ALTER TABLE assets ADD COLUMN batch_id      TEXT NOT NULL DEFAULT '';   -- 最近触碰批次 key
ALTER TABLE assets ADD COLUMN created_by_batch TEXT NOT NULL DEFAULT '';-- 首次创建批次 key,回滚依据

CREATE INDEX IF NOT EXISTS idx_assets_country ON assets(country) WHERE country IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_asn     ON assets(asn)     WHERE asn IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_batch   ON assets(created_by_batch) WHERE created_by_batch != '';
CREATE INDEX IF NOT EXISTS idx_assets_status  ON assets(asset_status) WHERE asset_status != '';

CREATE TABLE IF NOT EXISTS asset_import_batches (
    id            INTEGER PRIMARY KEY,
    batch_key     TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,               -- 显示名:引擎+查询摘要 / 文件名
    source_type   TEXT NOT NULL,               -- engine|file
    engine        TEXT,                        -- fofa|hunter|quake|shodan
    query         TEXT,
    file_name     TEXT,
    total_fetched INTEGER NOT NULL DEFAULT 0,
    imported      INTEGER NOT NULL DEFAULT 0,  -- 新建
    updated       INTEGER NOT NULL DEFAULT 0,  -- 更新已有
    failed        INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

注意:列名用 `asset_status` 避开潜在关键字;`os` 在 SQLite 非关键字,可用。

DSL 扩展(`db/asset_dsl.go`):

- string fields += `os/country/city/asn/org/banner/note/asset_status/importance/source_type`;**不用 `status` 别名**(`status` 已被 `knownNumericFields` 占用指向 `status_code`,`db/asset_dsl.go:60`,重绑会静默破坏存量 `status=200` 查询);
- array fields += `tag/tags → tags`;
- **修复存量缺陷**:数组字段 `==` 编译为 `value = ANY(col)`(`db/asset_dsl.go:354`)是 PostgreSQL 语法,SQLite 报 `no such function: ANY`——改为 `json_each` 精确匹配(`tag=="x"` 与既有 `tech=="x"` 一并修复);
- **extra 任意键**:字段名形如 `extra.<key>` 时编译为 `json_extract(extra, '$.<key>')` LIKE 表达式(key 仅允许 `[A-Za-z0-9_.]`,防注入)。Builder check 已验证:tokenizer 的 `isIdentChar` 不含 `.`(`db/asset_dsl.go:463`),`extra.country=x` 现在会被切成裸词——需扩展 tokenizer 支持点分字段名并接入 `buildLeaf`;
- `batch` 精确匹配 → `created_by_batch = ?`;
- 裸词全文搜索列清单 `fullTextCols` 追加 `banner`。

`Upsert*Req` 全系扩展:新增 `OS/Country/City/ASN/Org/Banner/Extra/SourceType/SourceDetail/BatchKey` 字段;upsert SQL 语义:

- 事实型字段(Banner/os/geo/asn/org):`COALESCE(EXCLUDED.x, assets.x)`(新值非空则覆盖——引擎数据比库内旧值权威;实现者可复核,倾向覆盖最新);
  实际上 Banner 属于"最新探测结果",与 `status_code` 同类 → 直接覆盖 `EXCLUDED.banner`(非空时);geo/asn/org 用 COALESCE。
- `extra`:**真 JSON 对象合并**(`json_patch(assets.extra, EXCLUDED.extra)`)。Builder check 已验证存量缺陷:`assets.extra || EXCLUDED.extra` 在 SQLite 是文本拼接(`'{"x":1}' || '{}'` → `'{"x":1}{}'` 非法 JSON),`UpsertRootDomain`/`UpsertSubdomain` 现有 DO UPDATE 里就有这两处,且 scanAssets 忽略 unmarshal 错误会静默吞掉损坏——**修复这两处属于本设计范围**(导入会反复触发该路径)。SQLite `json_patch` 不可用时在 `db/jsonrows.go` 注册自定义 `json_merge_objects`(对齐既有 `json_merge_distinct` 模式)。
- `batch_id`/`source_type`/`source_detail`:**空值保留语义**——`CASE WHEN EXCLUDED.x<>'' THEN EXCLUDED.x ELSE assets.x END`(builder check 裁决:现有任务/agent/API 调用点都不传来源字段,无条件覆盖会把引擎导入的溯源在第一次任务触碰时抹成空);`batch_id` 同理(导入传 key,任务触碰不传则保留)。
- `created_by_batch`:仅在 INSERT 路径写入,UPDATE 路径不动(用 `EXCLUDED.created_by_batch` 只出现在 INSERT VALUES、DO UPDATE SET 不含该列实现)。

## 9. 引擎字段映射

| 归一化字段 | FOFA(fields=) | Hunter(web_api) | Quake(quake_service) | Shodan(host/search) |
| --- | --- | --- | --- | --- |
| IP | `ip` | `ip` | `ip` | `ip_str` |
| Port | `port` | `port` | `port` | `port` |
| Protocol | `protocol` | `protocol` | `service.name` 前缀/transport | `transport` |
| Domain | `domain` | `domain` | `hostname` | `hostnames[]` 首个 |
| URL | `link`/`host` | `url` | `service.http.host` | `http.url`(无则拼) |
| Title | `title` | `web.title`(构造) | `service.http.title` | `http.title` |
| StatusCode | — | `status_code` | `service.http.status_code` | `http.status` |
| Server | `server` | — | `service.http.server` | `http.server` |
| Banner | `banner` | — | `service.banner` | `data` |
| OS | `os` | — | `service.os`? (字段核实) | `os` |
| Country/City | `country_name`/`city` | `ip_country`?(字段核实) | `location.country_cn`/`city_cn` | `location.country_name`/`city` |
| ASN/Org | `asn`/`org` | — | `asn`/`org` | `asn`/`org` |
| ICP | `icp` | —(核实) | — | — |
| Technologies | — | `component[]{name,version}` | `service.discovery`/`finger`?(核实) | `product`/`cpe[]` |
| Favicon | `favicon`(mmh3) | — | `favicon`/`favicon_hash` | `shodan-favicon`?(核实) |
| Cert/Extra | `cert` | `domain_cert` | `cert`(`service.cert.*`) | `ssl.cert` |
| 首次/最后 | `lastupdatetime` | `updated_at` | `timestamp` | `last_update` |

标注"核实"的字段名以实现时抓真实 API 响应样本为准(§13 测试要求样本入库);表中确认字段来自各平台公开 API 文档口径。

**→ 资产展开**(一条 EngineRecord 经现有管线产生 1..N 行):

1. 有 domain/host → `UpsertSubdomain`(+管线自动建 root_domain;ICP 参与归属);**record_type 裁决:有 IP 时填 `A` 且 `record_value=[ip]`**——子域唯一键是 `(domain, COALESCE(record_type,''))`(`db/schema.sql:73`),空 record_type 导入后侦察再写 `A` 会拆成两行;无 IP 时留空(CNAME 未知);
2. http/https → `UpsertHTTPService{URL, Technologies, StatusCode, PageTitle, IP}` + os/banner + extra + source/batch;
3. 非 http → `UpsertOtherService{Domain/IP, Port, ServiceName, Banner}`(service_name 取 protocol/product);
4. `UpsertIP` 承载 **country/city/asn/org**(geo 的归属行;无 IP 的记录 geo 随域名行保留——域名-only 导入(FOFA domain 查询常态)仍可经 DSL country= 过滤,实现裁决与代码/测试一致)+ open_ports(管线 side effect 合并);
5. 每行写入 source/batch 列;extra 保留引擎原始字段(cert/jarm/favicon/first_seen/protocol 等)。

## 10. API 设计

凭据(设置页):

```
GET  /api/settings/search-engines      → {fofa:{email, key_masked, configured}, ...}
PUT  /api/settings/search-engines      → 全量写入(前端把未改动的 masked 值原样回传即不覆盖;或传 clear:true 清除)
POST /api/settings/search-engines/{engine}/test → 连通性测试(内置无害查询,如 FOFA is_domain='example.com' size=1)
```

导入:

```
POST /api/asset-imports/engines/{engine}/search  {query, page, size} → {total, records: EngineRecord[](带 preexisting 标记)}
POST /api/asset-imports/file/parse    multipart(file) 或 {engine_format?, content} → {records, detected_format, warnings}
POST /api/asset-imports/import        {records: EngineRecord[], source:{type,engine?,query?,file_name?}}
                                      → {batch_key, imported, updated, failed, errors[≤20]}
GET  /api/asset-imports/batches       → 批次列表(倒序,limit 100)
DELETE /api/asset-imports/batches/{batch_key} → {deleted_assets, skipped} 回滚:DELETE WHERE created_by_batch=? AND 四守卫条件(见 §7.4),未命中守卫的行计 skipped
```

请求体与上传(builder check 勘误):导入端点 2000 条 × 2KB banner 的 body 会超过既有 2MB 突变体约定(`server/assets.go:19`)——`asset-imports` 系列端点单独放宽到 32MB(`http.MaxBytesReader`);文件上传走 multipart,前端 `api()` helper 强制 JSON Content-Type,需要仿 `downloadArtifact` 的独立 fetch 路径。

`preexisting` 标记:search/parse 阶段对每条 record 计算库内唯一键(url / ip / (domain,ip,port,service_name))是否已存在,预览表格高亮,避免重复导入噪音。

标注:

```
PATCH /api/assets/{id}   {note?, tags?, importance?, asset_status?}   → 更新标注(仅这几个字段)
```

批量标注(选中多行加同一标签)视前端工作量取舍,首版可只做单条;列 `PATCH` 语义与 `insertAssets` 的批量 upsert 不冲突。

## 11. 前端改动

- **ImportAssetsDrawer**(新组件,`components/asset/`):三个 tab——
  - 引擎导入:平台选择(4)→ 简单模式(域名/IP 输入)/语法模式(平台语法直输 + 常用语法速查链接)→ 搜索 → 预览表(host/port/protocol/title/icp/country/已存在标记)→ 全选/勾选 → 导入 → toast 批次统计;
  - 文件导入:拖拽上传 → 解析结果同预览表 → 导入;
  - 导入历史:批次列表(名称/时间/新建/更新/失败)+ 回滚按钮(ConfirmDialog)。
- **AssetsPage**:
  - 顶栏加「导入资产」按钮(引擎图标);
  - 详情抽屉增强:结构化字段区(OS/geo/ASN/org/banner/server/证书等 extra 展开为 kv)、人工标注区(备注 textarea、标签输入、importance/status 下拉,保存走 PATCH)、来源区(source_type/来源详情/批次)。
- **SettingsPage / SystemSettingsPage**:网络空间搜索引擎凭据区块(4 平台表单 + 测试按钮;挂载点实现者核实两页分工后择一,倾向 SystemSettingsPage 与代理池同区)。
- 类型与 store:`lib/types.ts` 补新字段;`useAssetsStore` 加 PATCH action;新增 `useAssetImportStore`(search/parse/import/batches 状态机)。

## 12. 改动清单

后端:

- `db/schema.sql`、`db/db.go`(`ensureAssetImportColumns` 迁移)、`db/assets.go`(struct 列扩展 + upsert 语句 + side effect Req 补传 BatchKey/Source + `UpdateAssetAnnotation` + 批次 store `db/asset_imports.go`:CreateBatch/FinishBatch/ListBatches/DeleteBatchRollback)。
- **存量缺陷修复**(本设计范围):`db/jsonrows.go` 注册 JSON 对象合并函数(或确认 `json_patch` 可用),替换 `UpsertRootDomain`/`UpsertSubdomain` 里损坏 `extra` 的 `||` 拼接(`db/assets.go:286,520`)。
- `db/asset_dsl.go`(新字段映射 + tokenizer 点分字段支持 + 数组 `==` 改 json_each + `extra.<key>` + fullTextCols)。
- 新 package `internal/assetimport/`:`types.go`(EngineRecord/Credentials)、`adapter.go`(接口+注册表)、`fofa.go`、`hunter.go`、`quake.go`、`shodan.go`、`maptoasset.go`(EngineRecord→Upsert 请求展开)、`parse.go`(csv/json/xlsx 解析+格式探测)、`normalize.go`(banner/extra 截断)。
- `server/asset_imports.go`(§10 全部端点)、`server/settings.go` 或既有 settings 文件追加 search-engines 凭据端点;`server/server.go` 注册路由;`server/server.go` 路由区新增 PATCH `/api/assets/{id}`。
- `go.mod`:新增 `excelize`(如未引入)。

前端:

- `frontend/src/components/asset/ImportAssetsDrawer.tsx`(+ 预览表、批次历史子组件);
- `frontend/src/pages/AssetsPage.tsx`(顶栏按钮 + 详情抽屉三区块);
- `frontend/src/stores/useAssetImportStore.ts`(新)、`useAssetsStore.ts`(PATCH action);
- `frontend/src/lib/types.ts`、`frontend/src/lib/api.ts`(新端点封装);
- 设置页凭据区块(挂载页核实后定)。

## 13. 测试

- **adapter**:httptest mock 四平台真实响应样本(样本 JSON 入 `internal/assetimport/testdata/`),断言字段归一化、分页、total 解析、鉴权失败报错文案;凭据脱敏断言。
- **映射/展开**:EngineRecord → 资产展开条数与各 Upsert 字段断言;ICP 归属走既有管线;截断(banner 2KB/extra 8KB)。
- **批次**:导入统计(imported/updated/failed);回滚守卫矩阵——未被触碰的删、任务认领的留、后续批次触碰的留、人工标注过的留(响应 skipped 计数);`created_by_batch` 不被后续 upsert 覆盖;source/batch 空值保留语义(任务触碰后引擎溯源仍在)。
- **extra 合并回归**:重复导入/重复 upsert 同一行后 `extra` 仍是合法 JSON 且含新旧键(存量 `||` 拼接缺陷的回归测试)。
- **DSL**:新列字段、`tag=`/`tag==`(数组 `==` 在 SQLite 真实执行)、`extra.<key>`(tokenizer 点分)、`asset_status`(确认 `status=200` 语义不变)、`batch`、裸词命中 banner。
- **解析**:csv(UTF-8/GB18030)/json/xlsx 样本解析;格式探测;20MB 上限。
- **标注 PATCH**:字段白名单(不可改 type/ip 等)、非法 importance/status 拒绝。
- **前端**:ImportAssetsDrawer 渲染/预览勾选/导入 payload;useAssetImportStore 状态机;详情抽屉标注编辑保存;store 测试沿用既有模式。

## 14. 留给实现者的决定

- `internal/assetimport` 包落点与是否复用 `llmhttp` 的出网客户端(代理配置接管方式)。
- 各平台"核实"字段以真实 API 响应样本为准逐一确认(文档无法保证字段名零漂移);Hunter/Quake 无 ICP 字段时的归属回退行为。
- 设置页凭据区块的挂载页(SettingsPage vs SystemSettingsPage,读两页现有分区后定)。
- 批量标注(多行加标签)是否首版交付,依前端工作量裁量。
- excelize 引入前核对 go.mod 是否已有等价依赖(已核对:go.mod 现无 excelize,需引入)。
- `json_patch` 在打包的 SQLite 构建中可用性核实;不可用则走 `db/jsonrows.go` 注册 `json_merge_objects`(对齐 `json_merge_distinct` 模式)。
