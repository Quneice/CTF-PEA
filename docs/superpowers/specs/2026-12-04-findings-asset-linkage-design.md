# 漏洞发现 ↔ 资产库联动:资产侧入口 + 按公司筛选 — 设计

日期:2026-12-04
分支:asset-enrichment-import

## 意图与缘由

漏洞与资产的关联**数据层已存在**(findings.asset_ids + asset_scope 子树过滤 +
漏洞页「资产树」视图),缺的是两个入口:① 从资产库出发看漏洞;② 漏洞页按
公司筛选。本次补齐这两个入口,不新建关联存储。

## 目标 / 非目标

**目标**
- G1 资产页:公司卡片与资产详情抽屉提供「查看漏洞」入口,跳到漏洞发现页并
  自动按该公司/该资产(含子树)过滤。
- G2 漏洞发现页:筛选条新增「公司」下拉,任意视图下按公司过滤漏洞列表与
  统计(与现有筛选条件叠加)。
- G3 URL 参数约定:漏洞页支持 `?company=<id>` 与 `?asset_scope=<key>` 初始化
  筛选(沿用上游 ?task= 同款机制,跳转入口靠它传状态)。

**非目标**
- 不改漏洞↔资产的锚定写入路径(asset_ids 仍由记录时锚点决定)。
- 不在资产详情抽屉里内嵌漏洞列表(跳转即可;后续想内嵌再立项)。
- 不动「资产树」视图本身。

## 方案取舍

### A1 按公司过滤的实现
- **选:FindingFilter 新增 CompanyID,SQL 直接按资产归属匹配** —
  `EXISTS (json_each(f.asset_ids) JOIN assets a ON a.id=… AND a.company_id=?N)`。
  语义 =「漏洞挂接的资产归属该公司」,不依赖资产树展开,列表/统计/分组三个
  接口共用 FindingFilter.where() 自动生效。
- 弃:复用 asset_scope=c:<id> 树展开 — 树只含有发现的资产,语义重载且仅在
  资产树视图生效,和「资产树选中」状态互相打架。

### A2 公司筛选与资产树选中的并存
- **选:AND 语义**,两个独立状态互不覆盖(公司是资产归属的硬条件,树选中是
  子树范围;公司 ⊆ 树选中时结果自然为两者的交集)。

## 改动清单

**server/db**
- `db/findings.go`:FindingFilter 增 `CompanyID int64`;where() 增对应 EXISTS
  分支(走 json_each,零赋值语义:0 = 不筛)。
- `server/findings_groups.go`(findingFilterFromQuery):读 `company_id`。
- 测试:按公司过滤命中/不命中/公司无资产三态;与 asset_scope 并存 AND。

**frontend**
- `useFindingsStore.ts`:筛选状态增 `companyId`;filterParams 透传;URL 参数
  初始化 `company` / `asset_scope`(后者映射 assetScope,含资产树视图联动)。
- `FindingsPage.tsx`:筛选条加「公司」下拉(数据 GET /api/companies,复用
  useAssetsStore);显示当前生效的资产树选中态芯片可清除。
- `CompanyCard.tsx`:卡片操作区加「漏洞」按钮 → `/findings?company=<id>`。
- `AssetsPage.tsx` 详情抽屉:操作区加「查看漏洞」→ `/findings?asset_scope=a:<id>`。

## 留给实现者裁决的小项

- 公司下拉数据在漏洞页的加载时机(首次展开筛选条即拉,失败降级为输入框)。
- 资产详情抽屉按钮放「操作」列还是摘要区(实现时看空间,不回询)。

## 测试策略(TDD)

- db:CompanyID 过滤三态 + 与 assetIds/asset_scope 并存;server:company_id
  query 参数端到端;frontend store:filterParams/URL 初始化;组件:公司下拉
  与跳转入口渲染。
