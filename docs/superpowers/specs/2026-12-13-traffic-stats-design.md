# 流量统计（持续时间 / 端点 / 协议 / 按地址聚合）设计

日期：2026-12-13
状态：已实施（2026-12-13）

## 1. 背景与目标

流量页目前只有逐条列表与 host 下拉计数，缺少整体分析视图。需要基于已抓取的流量索引，提供：

1. 总流量持续时间；
2. 端点数量；
3. 协议分布；
4. 每个地址（host）的流量、包数、端点数量。

数据源是记录型 MITM 的 SQLite 索引 `traffic/_index/index.sqlite`（表 `exchanges`），字段：`host / method / url / url_template / status / content_type / req_len / resp_len / ts`。不引入新的抓包格式。

## 2. 统计口径（已与用户确认）

- **地址**：按抓包时记录的 `host` 分组（IP 字面量或域名原样）。不记录目标真实 IP，历史数据也可用。表格列名「目标地址（IP / Host）」。
- **流量**：`req_len + resp_len`，即请求正文 + 响应正文字节。不是链路层字节，UI 标注「正文流量」。
- **包数**：按 HTTP 请求计，每个 exchange = 1 包；UI 标注「包数（请求）」，并说明不等同于网络层包数。
- **端点**：`host + url_template` 去重。`url_template` 由 `db.TemplatePath` 归一化（数字/UUID/hex/长 token → `{id}/{uuid}/{hex}/{token}`），与应用资产模型的端点口径一致。
- **持续时间**：筛选范围内最早与最晚一条流量的时间跨度（`MAX(ts) - MIN(ts)`），并展示首/末时间。不是请求耗时之和。
- **协议**：按 URL scheme 分 `http` / `https`；另附 HTTP 方法分布。WebSocket 升级请求仍按 http/https 计。
- **统计范围**：复用流量页现有筛选（task 域、host、method、q、body、path、status、resp_min/max）。不新增时间范围筛选（后续可加）。

## 3. 方案取舍

### A. 服务端 SQL 聚合（选定）

在 traffic 包新增 `Stats(PageQuery)`，复用列表的 WHERE 构造，用 SQL 的 `COUNT/SUM/MIN/MAX/GROUP BY` 一次算出汇总、协议、方法、按 host 聚合。前端新增「统计」视图调用 `GET /api/traffic/stats`。

优点：结果覆盖全部匹配行，不受分页限制；实现集中在既有索引；数据量中等时性能可接受（host/ts/url_template 均有索引）。
代价：对大库的 `COUNT(DISTINCT host||url_template)` 会做一次扫描；按 host 聚合限制返回前 500 名，避免超大 JSON。

### B. 前端对已拉取的一页做聚合（否决）

只能统计当前页 25–200 条，不是全量，结论会误导。

### C. 维护物化统计表（否决）

每次写入增量更新多张聚合表，复杂度高；当前查询频率低，按需聚合足够。

## 4. 详细设计

### 4.1 traffic 包：`Stats`

新增 `traffic/stats.go`：

```go
type Stats struct {
    Count           int64          `json:"count"`
    Hosts           int64          `json:"hosts"`
    Endpoints       int64          `json:"endpoints"`
    FirstTS         int64          `json:"first_ts"`
    LastTS          int64          `json:"last_ts"`
    DurationSeconds int64          `json:"duration_seconds"`
    ReqBytes        int64          `json:"req_bytes"`
    RespBytes       int64          `json:"resp_bytes"`
    TotalBytes      int64          `json:"total_bytes"`
    Protocols       []ProtocolStat `json:"protocols"`
    Methods         []MethodStat   `json:"methods"`
    Addresses       []AddressStat  `json:"addresses"`
    AddressTotal    int64          `json:"address_total"`
}
type ProtocolStat struct { Name string; Requests int64; Bytes int64 }
type MethodStat   struct { Name string; Requests int64 }
type AddressStat  struct { Host string; Requests int64; Bytes int64; Endpoints int64; LastTS int64 }
```

SQL（均带同一 WHERE）：

- 汇总：
  `SELECT COUNT(*), COUNT(DISTINCT host), COUNT(DISTINCT host || ' ' || url_template), COALESCE(MIN(ts),0), COALESCE(MAX(ts),0), COALESCE(SUM(req_len),0), COALESCE(SUM(resp_len),0) FROM exchanges <where>`
- 协议：
  `SELECT CASE WHEN url LIKE 'https://%' THEN 'https' ELSE 'http' END AS proto, COUNT(*), COALESCE(SUM(req_len+resp_len),0) FROM exchanges <where> GROUP BY proto ORDER BY 2 DESC`
- 方法：`SELECT method, COUNT(*) ... GROUP BY method ORDER BY 2 DESC`
- 按地址：
  `SELECT host, COUNT(*), COALESCE(SUM(req_len+resp_len),0), COUNT(DISTINCT url_template), MAX(ts) FROM exchanges <where> GROUP BY host ORDER BY 3 DESC LIMIT 500`
- `duration_seconds = max(0, last_ts-first_ts)`；`address_total` 复用汇总里的 `COUNT(DISTINCT host)`。

重构：把 `Page` 内联的 WHERE 构造抽成 `func (t *Traffic) pageWhere(f PageQuery) (string, []any)`，`Page` 与 `Stats` 共用；行为不变，由现有 Page 测试兜底。

### 4.2 server：`GET /api/traffic/stats`

新增 handler（`server/traffic_stats.go`），参数与 `GET /api/traffic` 一致（`task_id/host/method/q/body/path/status/resp_min/resp_max`）：

- `traffic == nil` → `{enabled:false, ...零值}`（HTTP 200，与列表一致）。
- `task_id`：与列表相同，用 `Assets().HostsByTaskWithSources` 取 host scope；scope 为空 → 返回零值统计。
- 返回 `{enabled, proxy, ...Stats}`。
- 路由注册在 `server/server.go` 流量路由区：`GET /api/traffic/stats`（Go 1.22 精确匹配，与 `GET /api/traffic` 不冲突）。

### 4.3 前端：流量页「列表 / 统计」视图

- `TrafficHistory` 增加视图切换（列表 / 统计）。筛选条与状态条保持可见，统计视图复用当前 `useTrafficStore.filters` 与 task 域。
- 切到统计视图时暂停列表的 5s 自动刷新，切回列表恢复。
- 新增 `TrafficStats.tsx`：
  - KPI 卡：持续时间（首/末时间 hover）、端点数量、包数（请求）、正文流量（请求+响应）。
  - 协议分布：HTTP/HTTPS 环形图（或占比条），附方法分布条形图；颜色遵循 dataviz 规范。
  - 按地址表格：目标地址、流量、包数、端点、最近活动、流量占比；默认按流量降序，列头可点击本地排序；显示「共 N 个地址，展示前 500」。
  - 手动刷新按钮 + 加载/错误/空态；筛选变化或 task 域切换时自动重拉。
- 新增 `useTrafficStatsStore`：`stats/loading/error/load()`，带请求序号守卫（参照 `useTrafficStore`）；查询参数复用 `trafficQueryParams` 的筛选项拼装（抽出 `putTrafficFilters` 纯函数）。
- `lib/types.ts` 增加 `TrafficStats` 等 camelCase 类型；store 内做 snake_case → camelCase 映射。

### 4.4 图表规范

按 `dataviz` 技能执行：先确定图表形式与配色，再写组件；协议分布用分类色（HTTP/HTTPS 各一色），方法分布用单色深浅；不使用装饰性渐变。

## 5. 测试计划

后端：

- `traffic/stats_test.go`：用现有 `newFlow`/`record` 造数据：
  - 两台 host、http/https 混合、同一模板不同数字路径 → 断言 count/hosts/endpoints/duration/bytes/protocol/method/address 行。
  - host 筛选后统计只含该 host。
  - 空库 → 零值、无错误。
  - `Page` 现有测试回归（WHERE 重构）。
- `server/traffic_stats_test.go`：handler 空流量/正常 JSON/筛选参数透传（避免依赖 PG 的任务域）。

前端：

- `useTrafficStatsStore`：query 拼装、映射、错误态、过期响应守卫。
- `TrafficStats`：KPI 渲染、协议标签、地址行、空态。
- `TrafficHistory`：切到统计视图后拉取并渲染；切回列表。

手工验收：开启抓包跑一段混合 HTTP/HTTPS 流量 → 流量页切「统计」→ KPI/协议/地址表与列表条数一致；切换 host 筛选后统计同步收窄；任务域下只统计任务 scope。

## 6. 文件清单（预估）

- `traffic/traffic.go`（抽 WHERE）、`traffic/stats.go`（新增）
- `server/traffic_stats.go`（新增）、`server/server.go`（路由）
- `frontend/src/lib/types.ts`
- `frontend/src/stores/useTrafficStatsStore.ts`（新增）
- `frontend/src/stores/useTrafficStore.ts`（抽 `putTrafficFilters`）
- `frontend/src/components/traffic/TrafficStats.tsx`（新增）
- `frontend/src/components/traffic/TrafficHistory.tsx`（视图切换）
- 对应测试文件

## 7. 风险与回滚

- **大库聚合慢**：地址表限制前 500；统计仅在切到该视图时请求；后续可按需加时间范围/缓存。
- **口径误解**：UI 明确标注「正文流量」「包数（请求）」「目标地址（IP / Host）」「端点=归一化路径模板」。
- **WHERE 重构回归**：以既有 Page 测试与新增 Stats 测试覆盖。
- 回滚：移除路由与前端入口即可，无数据库迁移、无抓包格式变化。

## 8. 开放问题

- 是否需要时间范围筛选（最近 1h/24h/7d）——本期不做，统计范围由现有筛选决定。
- 地址表是否需要导出 CSV——本期不做。
