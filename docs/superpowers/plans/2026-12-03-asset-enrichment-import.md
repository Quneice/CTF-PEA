# 资产信息增强与网络空间搜索引擎导入 Implementation Plan

**Goal:** 资产库支持结构化扩展字段/人工标注/来源批次追踪,并以「预览确认后入库」方式接入 FOFA/Hunter/Quake/Shodan(API 直连 + 文件导入)。

**Architecture:** SQLite `assets` 表加 14 列 + `asset_import_batches` 批次表,upsert 走既有管线(side effect 传播批次字段,来源空值保留);新 Go package `internal/assetimport` 承载引擎 adapter/字段映射/文件解析,server 层薄壳暴露 REST;前端 `ImportAssetsDrawer` 三 tab + 详情抽屉增强 + 设置页凭据区块。

**Tech Stack:** Go(Wails 双进程:server + sidecar 不涉及)、SQLite(modernc 驱动,自定义标量函数模式 `db/jsonrows.go`)、excelize(新增)、React+TS+zustand+vitest。

**Spec:** `docs/superpowers/specs/2026-12-03-asset-enrichment-import-design.md`(执行者两份都读)

## Global Constraints

- API key 只存本地 settings 表;日志/AI 上下文/GET 响应均不得出现(key GET 脱敏:只回 `configured: bool` + `masked`(末 4 位))
- 单条 Banner 截断 2KB、`extra` 序列化 cap 8KB;预览 cap 1000 条;单批导入 cap 2000 条;文件解析 cap 20MB
- `asset-imports` 系列端点 body cap 32MB(`http.MaxBytesReader`),其余维持 2MB 约定
- DSL `status` 别名不动(仍指 `status_code`);新状态字段名 `asset_status`
- 来源字段空值保留语义:`CASE WHEN EXCLUDED.x<>'' … ELSE assets.x END`;`created_by_batch` 仅 INSERT 写入
- 回滚四守卫:`created_by_batch=? AND batch_id=created_by_batch AND task_ids='[]' AND note='' AND tags='[]' AND importance='' AND asset_status=''`
- 导入只走资产 upsert 管线,不触发任务/扫描/通知;引擎查询超时 15s;出网复用出口代理设置(与 `server/server.go:4282 testWebSearch` 同口径)
- 子域导入:有 IP 时 `record_type='A'`、`record_value=[ip]`;无 IP 留空

## Review Focus

- **SQLite 方言**:自定义函数注册后才可在 SQL 使用(`db/jsonrows.go` init 模式);数组 `==` 现为 PG `ANY()` 语法必须改写 — 归 Task 1/5 测试
- **upsert 语义回归**:重复导入同一条不得损坏 `extra`(存量 `||` 拼接缺陷)— 归 Task 1/3 测试
- **回滚守卫矩阵**:任务认领/后续批次/人工标注过的行不得被删 — 归 Task 4 测试矩阵
- **脱敏**:凭据 GET/测试端点/错误信息不得回显完整 key — 归 Task 10 测试
- **截断与上限**:banner/extra/预览/批次/文件大小边界 — 归 Task 8/9/11 测试

---

### Task 1: JSON 对象合并函数 + 存量 `extra` 拼接缺陷修复

**Files:**
- Modify: `db/jsonrows.go`(init 里注册新函数)
- Modify: `db/assets.go:286`(UpsertRootDomain DO UPDATE)、`db/assets.go:520`(UpsertSubdomain DO UPDATE)
- Test: `db/assets_test.go` 追加

**Interfaces:**
- Produces: SQLite 标量函数 `json_merge_objects(a,b)` — 浅合并两个 JSON 对象,b 覆盖 a;任一参数 NULL/空/非对象时返回另一方的文本;两坏全坏返回 `'{}'`。后续所有 upsert 的 extra 合并都用它。

- [ ] **Step 1: 写失败测试** — `TestUpsertExtraMergeStaysValidJSON`:同一 root domain 先 upsert(extra `{"fofa_q":"x"}`),再 upsert(extra `{"quake_ts":"y"}`);断言读回 `extra` unmarshal 无错且同时含两个键。此测试现在应失败(文本拼接产生非法 JSON)。附 `TestJSONMergeObjectsFn`:`db.QueryRow("SELECT json_merge_objects('{\"a\":1,\"b\":2}','{\"b\":3}')")` 断言结果含 a=1,b=3;NULL 参数用例。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestUpsertExtraMergeStaysValidJSON|TestJSONMergeObjectsFn'`,预期 unmarshal/函数不存在错误。
- [ ] **Step 3: 实现** — `jsonrows.go` init 内仿 `json_merge_distinct` 用 `mustRegister("json_merge_objects", 2, …)` 注册(Go map 浅合并实现,不依赖 SQLite `json_patch` 可用性);两处 upsert SQL 把 `extra = assets.extra || EXCLUDED.extra` 换成 `extra = json_merge_objects(assets.extra, EXCLUDED.extra)`。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令,全绿;并跑 `go test ./db/` 确认无回归。
- [ ] **Step 5: Commit** — `git add db/jsonrows.go db/assets.go db/assets_test.go && git commit -m "fix(db): extra 合并改 json_merge_objects,修复 || 文本拼接损坏 JSON"`

### Task 2: Schema 迁移 + Asset 结构体扩展

**Files:**
- Modify: `db/schema.sql`(assets 建表语句内追加新列定义 + 索引 + `asset_import_batches` 表)
- Modify: `db/db.go:230-233` 区域(迁移调用)
- Create: `db/asset_imports.go`(迁移函数先放这里,Task 4 再补 store)
- Modify: `db/assets.go`(Asset struct + `assetSelectCols` + `scanAssets`)
- Test: `db/assets_test.go`

**Interfaces:**
- Produces: `assets` 新列(全部可空或带默认):`os/country/city/asn/org/banner TEXT`、`note TEXT NOT NULL DEFAULT ''`、`tags TEXT NOT NULL DEFAULT '[]'`、`importance TEXT NOT NULL DEFAULT ''`、`asset_status TEXT NOT NULL DEFAULT ''`、`source_type TEXT NOT NULL DEFAULT ''`、`source_detail TEXT NOT NULL DEFAULT '{}'`、`batch_id TEXT NOT NULL DEFAULT ''`、`created_by_batch TEXT NOT NULL DEFAULT ''`;索引 `idx_assets_country/idx_assets_asn/idx_assets_batch/idx_assets_status`(条件索引,DDL 见 spec §8);表 `asset_import_batches`(spec §8 原文 DDL)。
- Produces: `Asset` struct 新字段(蛇形 json tag,与列名一致):`OS/Country/City/ASN/Org/Banner *string`(可空列用指针,omit 空)、`Note/Importance/AssetStatus/SourceType/BatchID/CreatedByBatch string`、`Tags []string`、`SourceDetail map[string]any`;`scanAssets` SELECT 列表同步追加(全部 `COALESCE`/`CAST` 处理)。
- Produces: `func ensureAssetImportColumns(ctx context.Context, e schemaQueryExecer) error` — 仿 `db/finding_quality.go:188` 模式(pragma_table_info 探测 + ALTER ADD COLUMN),追加 4 条条件索引与批次表(`CREATE TABLE IF NOT EXISTS`)。

- [ ] **Step 1: 写失败测试** — `TestAssetImportColumnsMigrated`:打开测试 DB,`SELECT count(*) FROM pragma_table_info('assets') WHERE name IN (...)` 断言 14 列全存在;`pragma_table_info('asset_import_batches')` 断言表存在。`TestAssetRoundtripNewFields`:`UpsertRootDomain` 后手写 `UPDATE assets SET os='Linux', country='中国', tags='["tag1"]', note='备注' WHERE id=?`,再 `GetByIDs` 读回断言各字段。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestAssetImportColumnsMigrated|TestAssetRoundtripNewFields'`。
- [ ] **Step 3: 实现** — schema.sql 加列+表+索引;`ensureAssetImportColumns` 处理老库;`db/db.go` 迁移序列在 `ensureFindingQualityColumns` 之后追加调用;Asset struct/select/scan 扩展。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./db/` 全量。
- [ ] **Step 5: Commit** — `git add db/ && git commit -m "feat(db): assets 14 新列+批次表迁移,Asset struct 扩展"`

### Task 3: Upsert 全系扩展 + side effect 批次传播 + 空值保留

**Files:**
- Modify: `db/assets.go`(6 个 Upsert*Req、6 条 upsert SQL、`linkHostAssets`、`UpsertSubdomain` 内部 UpsertIP 调用)
- Test: `db/assets_test.go`

**Interfaces:**
- Produces: 每个 Upsert*Req 追加:`OS/Country/City/ASN/Org/Banner string`、`Extra map[string]any`、`SourceType/SourceDetail/BatchKey string`(`SourceDetail` 为 map,SQL 绑定前 marshal;空 map 绑 `'{}'`)。`UpsertHTTPServiceReq`/`UpsertOtherServiceReq` 另有 banner 直接覆盖语义。
- Produces: SQL 语义(spec §8):geo/asn/org/os `COALESCE(EXCLUDED.x, assets.x)`;banner `COALESCE(EXCLUDED.banner, assets.banner)`(引擎值非空则新,同 status_code 口径);`extra = json_merge_objects(...)`(Task 1 函数);source/batch 三列 `CASE WHEN EXCLUDED.x<>'' THEN EXCLUDED.x ELSE assets.x END`(source_detail 判断 `EXCLUDED.source_detail<>'{}'`);`created_by_batch` 只在 INSERT VALUES 出现,DO UPDATE SET 不含。
- Produces: `linkHostAssets(domain, rootDomain string, taskID int64, batchKey, sourceType, sourceDetail string)` 与 `UpsertSubdomain` 内部 `UpsertIP` 调用补传(调用方有值才传,保持空值保留)。**既有调用点不传新字段即行为不变**——这是空值保留语义的验收核心。

- [ ] **Step 1: 写失败测试** — 表驱动 `TestUpsertEngineFieldsSemantics`,用例:① UpsertSubdomain 全字段 → 读回各新列;② 同 key 再 upsert 只带 `BatchKey="b2"` → geo/os/source_type/source_detail 保留,banner 非空时更新,`created_by_batch` 仍 "b1",`batch_id` 变 "b2";③ 先带 source 的 upsert 再**不带任何新字段**的 upsert → source 三列原值保留(空值保留);④ `UpsertSubdomain{Domain, RecordType:"A", RecordValue:[ip], BatchKey}` → 内部 side effect 创建的 ip 行 `created_by_batch` 同值;⑤ Extra map 两次不同键 → json_merge_objects 合并(接 Task 1)。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run TestUpsertEngineFieldsSemantics`(Req 无新字段,编译失败即预期)。
- [ ] **Step 3: 实现** — Req/SQL/内部调用传播照 Interfaces;`sourceDetailJSON` 小 helper(nil map → `'{}'`)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./db/ ./server/` 全量回归(既有调用点不改应全绿)。
- [ ] **Step 5: Commit** — `git add db/ && git commit -m "feat(db): upsert 全系扩展引擎字段/溯源列,空值保留+批次传播"`

### Task 4: 标注 PATCH store + 批次 store + 回滚守卫

**Files:**
- Modify: `db/assets.go`(追加 `UpdateAssetAnnotation`)
- Modify: `db/asset_imports.go`(批次 store)
- Test: `db/asset_imports_test.go`(新)、`db/assets_test.go`

**Interfaces:**
- Produces: `type AssetAnnotation struct { Note *string; Tags []string; Importance string; AssetStatus string }`、`func (s *AssetStore) UpdateAssetAnnotation(id int64, ann AssetAnnotation) error` — 指针字段才更新(nil 保留原值);`Importance` 仅接受 `''|high|medium|low`,`AssetStatus` 仅接受 `''|alive|offline`,非法返回 error;tags marshal 为 JSON 数组。
- Produces: `type ImportBatch struct { ID int64; BatchKey, Name, SourceType, Engine, Query, FileName string; TotalFetched, Imported, Updated, Failed int64; CreatedAt string }`;`func (s *AssetStore) CreateImportBatch(b ImportBatch) (int64, error)`、`func (s *AssetStore) FinishImportBatch(batchKey string, total, imported, updated, failed int64) error`、`func (s *AssetStore) ListImportBatches(limit int) ([]*ImportBatch, error)`(倒序)、`func (s *AssetStore) RollbackImportBatch(batchKey string) (deleted, skipped int64, err error)` — 删除条件为 Global Constraints 四守卫全字面量;守卫未命中行计入 skipped。
- Produces: `func (s *AssetStore) CountExistingAssets(keys …)` 供 preexisting 标记 → 见 Task 8/11 接口(此处只落 SQL 原语:`ExistingURLs(urls []string) (map[string]bool, error)`、`ExistingServiceKeys(...)`)。

- [ ] **Step 1: 写失败测试** — `TestUpdateAssetAnnotation`:合法更新各字段/nil 保留/非法 importance 与 asset_status 报错;`TestRollbackImportBatchGuardMatrix` 四用例(spec §7.4):批内干净行删(deleted=1)、任务认领行留(task_ids 含值)、后续批次触碰行留(batch_id≠created_by_batch)、人工标注行留(skipped 计数正确);`TestListImportBatches` 排序与字段。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestUpdateAssetAnnotation|TestRollbackImportBatch|TestListImportBatches'`。
- [ ] **Step 3: 实现** — 按 Interfaces 签名与 SQL 语义写。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./db/` 全量。
- [ ] **Step 5: Commit** — `git add db/ && git commit -m "feat(db): 资产标注 PATCH + 导入批次 store + 四守卫回滚"`

### Task 5: DSL 扩展(新字段 / 点分字段 tokenizer / 数组 `==` 修复)

**Files:**
- Modify: `db/asset_dsl.go`(三个字段映射表、tokenizer、buildLeaf)
- Test: `db/asset_dsl_test.go`

**Interfaces:**
- Consumes: Task 2 的列。
- Produces: `knownStringFields` += `os/country/city/asn/org/banner/note/asset_status/importance/source_type`(**不加 status 别名**);`knownArrayFields` += `tag/tags → tags`;`knownNumericFields` 不动;`fullTextCols` += `banner`。
- Produces: tokenizer 字段名标识符允许 `[A-Za-z0-9_.]`(点分),`extra.<key>` 路径:key 必须匹配 `^[A-Za-z0-9_.]+$` 否则报「不支持的搜索字段」,编译为 `json_extract(extra, '$.<key>') LIKE ?`;`batch=<key>` → `created_by_batch = ?`(精确)。
- Produces: 数组字段 `==` 改为 `EXISTS (SELECT 1 FROM json_each(col) je WHERE CAST(je.value AS TEXT) = ?)`(替换 `= ANY(col)` 的 PG 语法,`db/asset_dsl.go:354`)。

- [ ] **Step 1: 写失败测试** — `TestDSLNewFields`:构造含新列值的资产行,逐字段 `country="中国"`、`os="Linux"`、`tag=="web"`、`tag=web`(模糊)、`extra.cert_issuer="Let's Encrypt"`、`batch=b1`、裸词命中 banner、`status=200` 仍按 status_code 过滤(数字断言保持);`TestDSLArrayExactSQLite`:数组 `==` 生成的 SQL 能在真实 SQLite 执行(驱动测试库直接 QueryDSL)。
- [ ] **Step 2: 跑测试确认失败** — `go test ./db/ -run 'TestDSLNewFields|TestDSLArrayExactSQLite'`。
- [ ] **Step 3: 实现** — 映射表/tokenizer/buildLeaf 照 Interfaces。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./db/`。
- [ ] **Step 5: Commit** — `git add db/asset_dsl.go db/asset_dsl_test.go && git commit -m "feat(db): DSL 新列/extra.<key>/tag 精确匹配,修复数组== PG 语法"`

### Task 6: assetimport 包 — 类型 + registry + FOFA adapter

**Files:**
- Create: `internal/assetimport/types.go`
- Create: `internal/assetimport/adapter.go`
- Create: `internal/assetimport/fofa.go`
- Create: `internal/assetimport/testdata/fofa_search.json`(真实响应结构样本)
- Test: `internal/assetimport/fofa_test.go`

**Interfaces:**
- Produces: `type EngineRecord struct { Engine string; IP string; Port int; Protocol, Domain, RootDomain, URL, Title, Server, Banner, OS, Country, City, ASN, Org, ICP, Favicon string; StatusCode int; Technologies []string; Extra map[string]any; FirstSeen, LastSeen string }`(全部 JSON tag 小写蛇形——前端预览直接消费此结构)。
- Produces: `type Credentials struct { Email, Key, Username, Token string }`(各平台按需取用);`type SearchResult struct { Total int64; Records []EngineRecord }`;`type Adapter interface { Name() string; Search(ctx context.Context, base string, cred Credentials, query string, page, size int) (SearchResult, error) }`;`func Get(name string) (Adapter, bool)` + `func Names() []string`(registry,`init` 各文件自注册)。
- Produces: FOFA adapter:`base` 默认 `https://fofa.info`(测试注入 httptest 地址);`GET {base}/api/v1/search/all?email=&key=&qbase64=&page=&size=&fields=host,ip,port,protocol,domain,link,title,server,icp,os,country_name,city,asn,org,banner,cert,favicon,lastupdatetime`;base64 标准编码 query;15s `http.Client` 超时;非 200 或 `error` 字段非空时返回含平台原文的 error(错误信息不得含 key)。
- Consumes: 出网 `http.Client` 由调用方(server)注入 — adapter 接受 `client *http.Client` 的构造选项或 package 级 `SetHTTPClient`(实现者定,测试需可注入 Transport 指向 httptest + 代理由 server 层配 Transport)。

- [ ] **Step 1: 写失败测试** — `TestFOFASearch`:httptest server 回放 `testdata/fofa_search.json`(含 header/title/icp/os/geo/asn/org/cert 字段与一条缺字段记录),断言 Records 归一化各字段、Total、缺字段为空串;`TestFOFAAuthError`:回放 `{"error":"...","errmsg":"邮箱或密码错误"}` 断言 error 文案含 errmsg 且**不含** URL 中的 key;`TestRegistry`:Get("fofa")/Names()。
- [ ] **Step 2: 跑测试确认失败** — `go test ./internal/assetimport/ -run 'TestFOFA|TestRegistry'`(包不存在,编译失败即预期)。
- [ ] **Step 3: 实现** — types/adapter/fofa 照 Interfaces。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: Commit** — `git add internal/assetimport/ && git commit -m "feat(assetimport): EngineRecord/adapter registry + FOFA adapter"`

### Task 7: Hunter / Quake / Shodan adapters

**Files:**
- Create: `internal/assetimport/hunter.go`、`internal/assetimport/quake.go`、`internal/assetimport/shodan.go`
- Create: `internal/assetimport/testdata/{hunter,quake,shodan}_search.json`
- Test: `internal/assetimport/{hunter,quake,shodan}_test.go`

**Interfaces:**
- Consumes: Task 6 的 `Adapter`/`EngineRecord`/`Credentials`。
- Produces: 三平台 Search 实现,鉴权与端点(spec §9,实现时以 testdata 样本核对字段名漂移):
  - Hunter:`GET https://hunter.qianxin.com/openApi/search?api-key=&username=&page=&page_size=&search=<base64(web.search=<query>)>&web_api=1`;响应 `data.arr[]{url,ip,port,protocol,domain,status_code,component[{name,version}],updated_at}`;component→Technologies(`name/version`);quota 耗尽(`code` 限流值)返回明确错误。
  - Quake:`POST https://quake.360.net/api/v3/search/quake_service`,header `X-QuakeToken`,body `{query,start,limit}`;`service.name/service.http.{title,server,status_code}/location.{country_cn,city_cn}/asn/org/timestamp/cert/favicon` 映射;`banner` 取 `service.banner`(缺失时拼 server)。
  - Shodan:`GET https://api.shodan.io/shodan/host/search?key=&query=&page=`;`ip_str/port/transport/hostnames/domains/{http:{title,server,status}}/data/banner 字段/product/os/location.{country_name,city}/asn/org/ssl.cert/shodan-favicon?` 映射;`hostnames[0]`→Domain,`domains[0]`→RootDomain 兜底。
- 注:三平台的"核实"字段以样本 JSON 为准;样本入 testdata 后字段映射与样本逐字段对应,发现真实字段名与 spec §9 漂移时以实测为准并在代码注释标注来源。

- [ ] **Step 1: 写失败测试** — 三平台各一个 `Test<Name>Search`(样本回放,断言 EngineRecord 字段映射,含 component/product → Technologies、cert → Extra["cert"])、`Test<Name>AuthError`(无效 key 错误文案无 key 泄漏)。
- [ ] **Step 2: 跑测试确认失败** — `go test ./internal/assetimport/`。
- [ ] **Step 3: 实现** — 三 adapter。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go build ./...`。
- [ ] **Step 5: Commit** — `git add internal/assetimport/ && git commit -m "feat(assetimport): Hunter/Quake/Shodan adapters"`

### Task 8: EngineRecord → 资产展开 + 截断归一化

**Files:**
- Create: `internal/assetimport/maptoasset.go`
- Create: `internal/assetimport/normalize.go`
- Test: `internal/assetimport/maptoasset_test.go`

**Interfaces:**
- Consumes: Task 3 `Upsert*Req` 新字段、Task 6 `EngineRecord`。
- Produces: `type AssetWrite struct { Kind string; RootDomain db.UpsertRootDomainReq; Subdomain db.UpsertSubdomainReq; HTTP db.UpsertHTTPServiceReq; Other db.UpsertOtherServiceReq; IPReq db.UpsertIPReq }`(Kind ∈ root_domain/subdomain/http/other/ip,只填对应成员;测试与 server 共用);`func ExpandRecord(r EngineRecord, taskID int64, batchKey, sourceType string, sourceDetail map[string]any) []AssetWrite`。展开规则(spec §9 裁决):domain 非空且≠IP → subdomain(有 IP 时 `RecordType:"A"`/`RecordValue:[ip]`,ICP 带入;管线自动建 root_domain);protocol http/https → http(URL 缺失时拼 `protocol://host:port`);非 http 有 port → other(service_name=protocol,空则 "tcp");有 IP → ip 行承载 country/city/asn/org;os/banner → service 行;全部行带 BatchKey/SourceType/SourceDetail;cert/jarm/favicon/first_seen/protocol → 各行 Extra。
- Produces: `func NormalizeRecord(r *EngineRecord) error` — Banner 截 2KB(rune 安全),Extra 单值字符串截 2KB、序列化总量超 8KB 时逐键丢弃至达标(保留 cert/icp 优先);超长返回 error 由调用方跳过该条。
- Produces: `func SimpleQuery(engine, target string) string` — 域名/IP → 各平台等价查询(FOFA `domain="x"` / `ip="x"`;Hunter 同构;Quake `domain:"x"`;Shodan `hostname:x` / `ip:x`);非域名非 IP 返回 error。

- [ ] **Step 1: 写失败测试** — `TestExpandRecord`:FOFA 全字段样本 → 断言 Write 条数与每条 Kind/关键字段(geo 落 IPReq、record_type=A、banner 落 service、source/batch 各行都有);`TestExpandRecordDomainOnly`(无 IP)→ 无 ip 行、geo 不丢进 subdomain 行;`TestNormalizeRecordCaps`:3KB banner、10KB extra → 截断后限值内且 cert 键保留;`TestSimpleQuery` 四平台 × 域名/IP;非法 target error。
- [ ] **Step 2: 跑测试确认失败** — `go test ./internal/assetimport/ -run 'TestExpand|TestNormalize|TestSimpleQuery'`。
- [ ] **Step 3: 实现** — maptoasset/normalize 照 Interfaces。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2。
- [ ] **Step 5: Commit** — `git add internal/assetimport/ && git commit -m "feat(assetimport): EngineRecord→资产展开 + 截断归一化 + 简单模式查询生成"`

### Task 9: 文件解析(csv / json / xlsx + 格式探测)

**Files:**
- Modify: `go.mod`/`go.sum`(引入 `github.com/xeger/go... `否—`github.com/xuri/excelize/v2`;先 `go get` 核对无等价已有依赖)
- Create: `internal/assetimport/parse.go`
- Create: `internal/assetimport/testdata/sample_{fofa.csv,fofa.xlsx,hunter.xlsx,quake.json,shodan.json,gb18030.csv}`
- Test: `internal/assetimport/parse_test.go`

**Interfaces:**
- Consumes: Task 6 `EngineRecord`、Task 8 `NormalizeRecord`。
- Produces: `type DetectedFormat struct { Engine string; Container string }`(engine ∈ fofa|hunter|quake|shodan;container ∈ csv|xlsx|json);`func ParseFile(data []byte) ([]EngineRecord, DetectedFormat, error)` — 探测顺序:xlsx 魔数(PK\x03\x04)→ excelize 读首 sheet,列头/单元格模式识别引擎与列;JSON → 结构嗅探(FOFA 无文件导出 JSON 常态,支持 quake 数组/shodan `matches[]`);CSV → 列头识别(FOFA `host,ip,port,...`;GB18030 探测 `golang.org/x/text/encoding/simplifiedchinese`,先试 UTF-8 合法性再试 GB18030);识别失败返回 error 让调用方要求手选 engine/container → `func ParseFileAs(data []byte, f DetectedFormat) ([]EngineRecord, error)`;总记录数上限 1000、原始字节上限 20MB(超限 error)。
- 各引擎列→EngineRecord 映射与 Task 7 adapter 同名对齐(FOFA xlsx 列头即 fields 名;Hunter xlsx 列头中文「URL/IP/端口/协议/组件…」映射表以样本为准)。

- [ ] **Step 1: 写失败测试** — 每样本一个用例:`TestParseFofaXlsx`/`TestParseHunterXlsx`/`TestParseQuakeJSON`/`TestParseShodanJSON`/`TestParseGB18030CSV` — 断言 DetectedFormat 与首条 EngineRecord 关键字段;`TestParseAutoDetect` 遍历样本断言 engine 识别;`TestParseSizeCap`:>20MB 拒绝(构造稀疏 xlsx 大内容或直接传超长 []byte 假 CSV);列头不识别 error。
- [ ] **Step 2: 跑测试确认失败** — `go test ./internal/assetimport/ -run TestParse`。
- [ ] **Step 3: 实现** — parse.go(+ `go get github.com/xuri/excelize/v2 golang.org/x/text`,核对 go.mod 无既有等价)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go build ./...`。
- [ ] **Step 5: Commit** — `git add go.mod go.sum internal/assetimport/ && git commit -m "feat(assetimport): xlsx/csv/json 文件解析 + 引擎格式探测"`

### Task 10: server — 搜索引擎凭据端点 + 连通性测试

**Files:**
- Create: `server/search_engines.go`
- Modify: `server/server.go`(路由注册区,`/api/settings/basic-auth` 附近追加三行)
- Test: `server/search_engines_test.go`

**Interfaces:**
- Consumes: Task 6 registry/adapter(`SetHTTPClient` 注入带代理的 client)、`db.GetSetting/SetSetting`。
- Produces: settings 键(平铺,仿 web-search 先例):`search_engine.fofa.email`、`search_engine.fofa.key`、`search_engine.hunter.api_key`、`search_engine.hunter.username`、`search_engine.quake.token`、`search_engine.shodan.api_key`。
- Produces: `GET /api/settings/search-engines` → `{"fofa":{"email":"x@y","key_masked":"****abcd","configured":true},…}`(**任何路径不回完整 key**;`key_masked` 为空时 `****`);`PUT /api/settings/search-engines` body `{"fofa":{"email":"…","key":"…|null|省略"}}` — 字段省略或 null 保留原值,显式 `""` 清除;写入走 `SetSettingsAtomic`;`POST /api/settings/search-engines/{engine}/test` body 可带未保存表单值(空回退存储值,仿 `testWebSearch` 口径)→ 用该平台最小查询(size=1)真连,200 + `{ok, error?, total?}`;测试请求与错误信息不得回显 key。

- [ ] **Step 1: 写失败测试** — `TestSearchEnginesCredMasked`:PUT 后 GET 断言 configured/masked 且响应体不含完整 key 串;`TestSearchEnginesPutPartial`:只传 fofa.key 不清 hunter;`TestSearchEngineTest`:httptest 假 FOFA(base 注入:PUT 一个 `search_engine.fofa.base_url` 测试专用键或 adapter 函数参数——实现者取后者)断言 ok=true;错 key 断言 `{ok:false}` 且无泄漏。
- [ ] **Step 2: 跑测试确认失败** — `go test ./server/ -run TestSearchEngine`。
- [ ] **Step 3: 实现** — handler + 路由 `mux.HandleFunc` 三行(位置对齐 `server/server.go:844-845` 风格)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./server/`。
- [ ] **Step 5: Commit** — `git add server/ && git commit -m "feat(server): 搜索引擎凭据端点(脱敏)+ 连通性测试"`

### Task 11: server — 导入端点 + PATCH /api/assets/{id}

**Files:**
- Create: `server/asset_imports.go`
- Modify: `server/server.go`(路由注册)
- Test: `server/asset_imports_test.go`

**Interfaces:**
- Consumes: Task 4 批次 store/`UpdateAssetAnnotation`、Task 6 adapter、Task 8 Expand/SimpleQuery、Task 9 ParseFile、Task 10 凭据读取、出网 client(带代理)。
- Produces:
  - `POST /api/asset-imports/engines/{engine}/search` `{query, page, size, simple_target?}` — simple_target 优先于 query(经 `SimpleQuery` 生成);size≤100 且 preview 总量 cap 1000(>1000 截断并在响应 `truncated:true`);逐条 `NormalizeRecord`;**preexisting 标记**:按 kind 计算 `url` / `ip` / `service`(domain,ip,port,service_name)唯一键批量查 `ExistingURLs/ExistingServiceKeys`,响应 record 附 `preexisting:true`;**不落库**。
  - `POST /api/asset-imports/file/parse` multipart `file`(否则 JSON `{engine_format?, container?, content_base64}`)→ `{records, detected_format, warnings[]}`;同 cap 同 Normalize。
  - `POST /api/asset-imports/import` `{records: EngineRecord[], source:{type:"engine"|"file", engine?, query?, file_name?}, task_id?}` — records ≤2000;`batchKey = "imp_" + 时间戳 + 6 位随机`;`CreateImportBatch` → 逐条 `ExpandRecord` + upsert(`failed` 逐条计数,错误聚合 `errors[≤20]`)→ `FinishImportBatch`;响应 `{batch_key, imported, updated, failed, errors}`。imported/updated 区分:upsert 前按唯一键存在性判断(与 preexisting 同一套查询原语)。
  - `GET /api/asset-imports/batches?limit=`、`DELETE /api/asset-imports/batches/{batch_key}` → `{deleted, skipped}`(守卫在 Task 4)。
  - `PATCH /api/assets/{id}` `{note?, tags?, importance?, asset_status?}` → 200 `{ok:true}`(非法值 400)。
  - 全部端点 body cap 32MB;handler 侧 `s.assetStore()` nil → 503(照 `server/assets.go:78` 模式)。

- [ ] **Step 1: 写失败测试** — `TestEngineSearchEndpoint`:httptest 假 FOFA + 存好凭据,search 断言 records/preexisting(预插一条同 URL 资产)/truncated;`TestImportEndpointRollback`:import 3 条(1 条撞已存在 URL)→ imported=2/updated=1 → rollback deleted=2;**再补一条任务触碰用例**:import 后 `UpsertSubdomain` 给同 domain 行合并 task_ids → rollback skipped=1 deleted=1;`TestImportCap2000`;`TestFileParseEndpoint`(multipart 传 sample_fofa.xlsx);`TestPatchAssetAnnotation` 合法/非法;`TestAssetImportsBodyCap` >32MB 413。
- [ ] **Step 2: 跑测试确认失败** — `go test ./server/ -run 'TestEngineSearch|TestImport|TestPatchAsset|TestFileParse|TestAssetImportsBody'`。
- [ ] **Step 3: 实现** — handler + 路由(注册区对齐 `server/server.go:975-991`)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `go test ./server/ ./db/`。
- [ ] **Step 5: Commit** — `git add server/ && git commit -m "feat(server): 资产导入端点(search/parse/import/batches/rollback)+ 资产标注 PATCH"`

### Task 12: 前端 — types / api 封装 / store

**Files:**
- Modify: `frontend/src/lib/types.ts`(Asset 新字段 + `EngineRecord`/`ImportBatch`/`DetectedFormat` 类型)
- Modify: `frontend/src/lib/api.ts`(新端点函数 + multipart 变体)
- Modify: `frontend/src/stores/useAssetsStore.ts`(`patchAnnotation`)
- Create: `frontend/src/stores/useAssetImportStore.ts`
- Test: `frontend/src/stores/__tests__/useAssetImportStore.test.ts`(对齐既有 store 测试位置;先 `ls frontend/src/stores/__tests__/` 核对惯例)

**Interfaces:**
- Consumes: Task 11 全部端点 JSON 契约。
- Produces: `api.ts` 新函数:`searchEngineAssets(engine, body)`、`parseImportFile(file: File, format?)`(FormData,走**绕过 Content-Type 强设**的裸 fetch 路径——照 `api.ts:129 downloadArtifact` 的自定义 fetch 写法,不用 `api()` helper)、`importAssets(body)`、`listImportBatches()`、`rollbackImportBatch(key)`、`patchAssetAnnotation(id, ann)`、`getSearchEngineSettings()`、`saveSearchEngineSettings(cfg)`、`testSearchEngine(engine, cred?)`。
- Produces: `useAssetImportStore` 状态机:`{engine, query, simpleTarget, searching, records, total, truncated, preexistingCount, selectedIds, parsing, parsedRecords, detectedFormat, importing, lastBatch, batches, error}` + actions:`search()`、`toggleSelect(id)`/`selectAll()`、`parse(file)`、`importSelected()`、`loadBatches()`、`rollback(key)`、`reset()`;`useAssetsStore.patchAnnotation(id, ann)` 成功后 `load()` 刷新。

- [ ] **Step 1: 写失败测试**(vitest)— `useAssetImportStore.test.ts`:mock api 模块,mock fetch;search→records/selected 状态;importSelected→payload 断言(records 只含 selected、source 带引擎与 query);rollback→loadBatches 刷新;parse→detectedFormat。
- [ ] **Step 2: 跑测试确认失败** — `cd frontend && npm test -- useAssetImportStore`。
- [ ] **Step 3: 实现** — types/api/store。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `npm test` 全量 + `npm run build`(tsc 类型)。
- [ ] **Step 5: Commit** — `git add frontend/src && git commit -m "feat(ui): 资产导入 store/api/types 与标注 PATCH action"`

### Task 13: 前端 — ImportAssetsDrawer + AssetsPage 接入

**Files:**
- Create: `frontend/src/components/asset/ImportAssetsDrawer.tsx`(可拆 `EngineImportTab.tsx`/`FileImportTab.tsx`/`ImportHistoryTab.tsx`,实现者定)
- Modify: `frontend/src/pages/AssetsPage.tsx`(顶栏「导入资产」按钮 + drawer 挂载)
- Test: `frontend/src/pages/__tests__/` 或 `frontend/src/components/__tests__/`(核对既有页面测试位置惯例,AssetsPage 有 `__tests__` 目录)

**Interfaces:**
- Consumes: Task 12 store/api、既有 `Drawer`/`Tabs`/`ConfirmDialog`/`EmptyState`/`useToastStore` 组件模式。
- Produces: 抽屉三 tab:
  - 引擎:平台 Select(4)→ 模式切换(简单:输入域名/IP → 提示生成的查询 `SimpleQuery` 由后端执行,前端只传 `simple_target`;语法:直输 + 平台语法速查链接 https://fofa.info/api 、hunter.qianxin.com/openApi 文档、quake.360.net、developer.shodan.io)→ 搜索按钮 → 预览表(host/port/protocol/title/icp/country/`preexisting` 徽章「库内已存在」)→ 全选/反选 → 「导入 N 条」→ 成功 toast(含 imported/updated/failed);
  - 文件:拖拽/选择 → 解析结果同预览表 → 导入;
  - 历史:`batches` 列表(名称/来源/时间/imported/updated/failed)+ 「回滚」按钮 → ConfirmDialog 文案含守卫语义(「仅删除未被任务认领且未人工标注的资产」)→ 成功 toast(deleted/skipped)。

- [ ] **Step 1: 写失败测试** — `ImportAssetsDrawer.test.tsx`:渲染三 tab;引擎 tab 输入 + 搜索 mock → 预览行渲染、preexisting 徽章;勾选后导入按钮文案计数;文件 tab 触发 parse;历史 tab 渲染批次 + 回滚确认后调用 rollback。
- [ ] **Step 2: 跑测试确认失败** — `cd frontend && npm test -- ImportAssetsDrawer`。
- [ ] **Step 3: 实现** — 组件 + AssetsPage 按钮(顶栏,「新建公司」左侧)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `npm test && npm run build`。
- [ ] **Step 5: Commit** — `git add frontend/src && git commit -m "feat(ui): 资产导入抽屉(引擎查询/文件导入/批次历史回滚)"`

### Task 14: 前端 — 详情抽屉增强(结构化字段/标注编辑/来源)

**Files:**
- Modify: `frontend/src/pages/AssetsPage.tsx`(详情 Drawer 内三区块;可抽 `components/asset/AssetDetailSections.tsx`)
- Test: `frontend/src/pages/__tests__/`(沿用 AssetsPage 测试文件追加)

**Interfaces:**
- Consumes: Task 12 `patchAnnotation`;Asset 新字段。
- Produces: 详情抽屉在既有 `dl` 之后追加:
  - 结构化字段区:os/country/city/asn/org/banner(可折叠 `<details>` 或等宽截断展开)、`SourceDetail`/`Extra` kv 平铺(值为对象/数组时 JSON.stringify 截断 200 字符);
  - 人工标注区:note textarea、tags 输入(逗号分隔,回显 chips)、importance/asset_status 两个 Select(''→未设置)、「保存标注」→ `patchAnnotation` → toast;
  - 来源区:source_type(映射中文:engine→搜索引擎/file→文件导入/agent→AI 任务/manual→手动)、batch_id(等宽小字)。

- [ ] **Step 1: 写失败测试** — 追加 AssetsPage 测试:打开含 os/tags/note 的 mock 资产详情 → 三区块渲染;编辑 note + 保存 → patchAnnotation 被调用且 payload 正确;非法 importance 前端禁用 Select 无该选项。
- [ ] **Step 2: 跑测试确认失败** — `cd frontend && npm test -- AssetsPage`。
- [ ] **Step 3: 实现** — 三区块。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `npm test && npm run build`。
- [ ] **Step 5: Commit** — `git add frontend/src && git commit -m "feat(ui): 资产详情抽屉——结构化字段/标注编辑/来源信息"`

### Task 15: 前端 — 设置页搜索引擎凭据区块

**Files:**
- Modify: 设置页(实现者先读 `frontend/src/pages/SystemSettingsPage.tsx` 与 `SettingsPage.tsx` 分区,凭据属系统配置 → 预期挂 SystemSettingsPage,与代理池/web-search 同区;若两页分工不同以实读为准)
- Test: 对应页面测试文件追加

**Interfaces:**
- Consumes: Task 10 端点、Task 12 `getSearchEngineSettings/saveSearchEngineSettings/testSearchEngine`。
- Produces: 「网络空间搜索引擎」卡片:四平台折叠子表单(email/api-key/token 等按平台字段)、每平台「测试连接」按钮(结果文案 ok/error)、统一「保存」(只提交改动字段——PUT 语义省略=保留,注意 masked 值 `****abcd` 不得作为新值提交:前端保存时对未编辑字段传 null)。

- [ ] **Step 1: 写失败测试** — 渲染四平台表单;填 FOFA key 保存 → saveSearchEngineSettings payload 只含 fofa 且 key 为输入值;测试按钮 → testSearchEngine(engine) 调用;未编辑平台不在 payload。
- [ ] **Step 2: 跑测试确认失败** — `cd frontend && npm test -- SystemSettings`(以实际挂载页为准)。
- [ ] **Step 3: 实现** — 卡片组件。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 + `npm test && npm run build`。
- [ ] **Step 5: Commit** — `git add frontend/src && git commit -m "feat(ui): 设置页搜索引擎凭据配置与连通性测试"`

---

## 收尾(全任务后)

- `go build ./... && go test ./...`(或项目惯用的全量入口;build/bin 侧桌面产物不在此计划范围)
- `cd frontend && npm test && npm run build`
- `docs/pentest-tools.md` 或 CHANGELOG.md 追加一段使用说明(引擎凭据入口、导入抽屉、DSL 新字段表)——并入 Task 15 提交
- 手工冒烟清单(交用户):配 FOFA key → 查询 example.com → 预览 → 导入 → 详情抽屉标注 → DSL `country="中国"` → 回滚批次
