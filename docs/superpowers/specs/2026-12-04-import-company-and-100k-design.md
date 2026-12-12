# 资产导入:指定公司 + 文件导入上限 10 万条 — 设计

日期:2026-12-04
分支:asset-enrichment-import
前置:2026-12-03-asset-enrichment-import-design.md(导入功能 v1)

## 意图与缘由

v1 导入只能走范围规则自动归属(ICP/域名/IP),无法把数据显式归到某个公司;
预览/入库上限 1000 条(引擎查询实际单页仅 100 条),大文件导入被截断。
本次:① 导入时下拉指定目标公司;② 文件导入全链路提升到 10 万条。

## 目标 / 非目标

**目标**
- G1 导入抽屉(引擎 tab 与文件 tab)提供公司下拉:列出已有公司,默认
  「不指定(自动归属)」;选中后本批资产显式归属该公司。
- G2 文件导入(xlsx/csv/json)解析、预览、入库全链路支持 10 万条。
- G3 大数据量可用性:预览表分页;提交分块上传带进度;已有标记查询分块;
  入库分块事务(不因 10 万条拖到不可用)。

**非目标**
- 引擎在线查询的翻页拉取(后续单独做;引擎 tab 维持单页 100 条,但公司
  下拉对它同样生效)。
- 导入抽屉内新建公司(仍走资产页公司管理)。
- 解析协议改造(仍一次性返回解析结果;50MB 级响应是已知可接受成本)。

## 方案取舍

### A1 指定公司的实现路径
- **选:显式公司贯通 upsert 管线** — 5 个 Upsert*Req 加 `CompanyID *int64`;
  非空时跳过 `resolveCompanyWithICP`,INSERT 以 `company_source='explicit'`
  落库;冲突时沿用既有 CASE 语义(既有 explicit 不可被夺走,scope 可被
  本次导入显式归属)。级联 side effect(UpsertSubdomain→root_domain/ip、
  UpsertHTTPService→linkHostAssets/UpsertIP、OtherService 同理)传播同一公司。
- 弃:导入后 UPDATE 批次行 — 会绕开「导入代码不得自己写归属 SQL」的设计
  约束,且对「更新已存在资产」场景与 upsert CASE 语义不一致。

### A2 10 万条的传输与入库
- **选:前端分块提交** — 每 2000 条一个请求,首响应对的 batch_key 透传给
  后续分块,合并为**一个导入批次**(历史/回滚粒度不变);db 新增
  `AddImportBatchCounters`(增量累加)。单请求体小、内存平稳、可显示进度。
- 弃:单请求 128MB body 一次提交 — 渲染进程 JSON.stringify 100MB 级、
  服务端一次性解码,失败不可续。

### A3 预览大列表
- **选:客户端分页**(每页 50 行 + 页码控件);勾选状态保持数组,热路径
  (importSelected)改 Set 成员判定消 O(n²)。
- 弃:虚拟滚动 — 引入依赖/重构大,分页已满足。

## 改动清单

**db 层**
- `db/assets.go`:`UpsertRootDomainReq/UpsertSubdomainReq/UpsertHTTPServiceReq/
  UpsertOtherServiceReq/UpsertIPReq` 增 `CompanyID *int64`;非空 → 跳过
  scope 解析,VALUES 的 `company_source` 由硬编码 `'scope'` 改参数化
  ('explicit');级联调用传播。`linkHostAssets` 增公司参数。
- `db/asset_imports.go`:`ExistingURLs/ExistingDomains/ExistingIPs` 分块
  (900/查询,SQLite 变量数安全);`ExistingServiceKeys` 改行值 IN 分块
  (每查询 225 元组);新增 `GetImportBatch`、`AddImportBatchCounters`。

**internal/assetimport**
- `ExpandRecord` 增 `companyID *int64` 参数,填进全部 AssetWrite。

**server**
- `server/asset_imports.go`:`assetImportPreviewCap` 1000→100000;
  `assetImportMaxParse` 20MB→100MB;解析端点 body 上限独立提到 160MB
  (base64 路径留 33% 余量),其余端点维持 32MB。
- `importCommit` body 增 `company_id *int64`(校验公司存在,400 无效)、
  `batch_key string`(存在则累加计数,不新建批次);入库循环按 500 条/块
  包事务(块失败整块计 failed,错误截断上报),逐写独立事务移除。
- `importFileParse` 截断口径改为 100000(如实上报 truncated 不变)。

**frontend**
- `lib/api.ts`:`importAssets` body 增 `company_id?`、`batch_key?`。
- `useAssetImportStore.ts`:`companyId` 状态 + setter;`importSelected`
  Set 化勾选判定;分块顺序上传(2000/块)聚合结果,`importProgress
  {done,total}` 暴露;truncated 文案更新。
- `ImportAssetsDrawer.tsx`:抽屉顶部公司下拉(数据 `useAssetsStore`
  的 companies,打开时拉取);预览表分页控件;导入按钮显示进度。

## 留给实现者裁决的小项

- `FinishImportBatch` 保留(兼容既有调用/测试),新路径统一走
  AddImportBatchCounters。
- 分页 PAGE_SIZE=50;分块大小:上传 2000、事务 500(实现时可微调,不回询)。
- 若既有 server/db 测试断言旧上限(1000/2000),同步更新断言。

## 测试策略(TDD)

- db:5 类 upsert 显式公司(新建=explicit;撞 scope 行=接管;撞他人
  explicit 行=保留原归属;nil=自动归属不变);子域/HTTP 级联传播;
  Existing* 超 999 键分块正确;AddImportBatchCounters 累加。
- server:commit 带 company_id 落库验证、无效公司 400;batch_key 分块
  累加合并为一批;解析 10 万条截断如实上报。
- assetimport:ExpandRecord 传递 companyID 到全部写入。
- frontend store:分块上传调用次数/聚合/进度;company_id 进 body;
  组件:公司下拉、分页控件。
