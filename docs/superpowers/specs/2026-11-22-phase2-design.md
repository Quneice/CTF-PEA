# CTF-PENTEST Phase 2 设计文档(全功能对齐上游)

日期:2026-11-22
状态:待用户确认
前置:Phase 1 MVP 已交付(`docs/superpowers/plans/2026-11-20-phase1.md`),9 个页面 + Wails 壳 + SQLite 化已上线
上游基线:Quneice/CTF-PEA v0.3.30(`upstream/main`,前端源码 30 个页面约 3 万行)

## 1. 意图与为什么

Phase 1 只做了"能跑通一轮探索"的最小闭环(dashboard/chat/tasks 基础三 tab/findings 列表/LLM 设置/环境设置)。上游 Web 版的全部能力——资产库、流量审计、探索链路、覆盖图、审批、Agent/MCP/技能/工具管理、计划任务、报告等——桌面版都没有。Phase 2 把上游 Web UI 的**全部功能**移植到桌面版前端,使桌面 exe 成为上游的功能完整替代(仅裁剪 3 处纯服务器部署特性,见"非目标")。

## 2. 已确认的决策(用户拍板)

| 决策点 | 选择 |
|---|---|
| 移植范围 | 全部页面完全对齐上游(30 页,含任务详情 13 tab) |
| 事实依据 | 以上游源码为准(不依赖运行中的 Docker 实例) |
| 交付节奏 | 一份 Phase 2 计划,逐任务实现+提交,一次做完 |
| 移植策略 | **功能对齐 + 桌面约定重写**:API/交互/功能完全对齐,代码按 Phase 1 约定写,文案中文硬编码 |
| 通用组件 | **手写精简组件集**,不引入 radix/shadcn |
| 图可视化 | 沿用上游同款库:@xyflow/react(探索链路/lineage)+ @antv/g6 v5(覆盖图),均兼容 React 18 |

## 3. 目标

1. 上游 30 个路由的全部功能在桌面版可用且交互等价(列表→详情→编辑→导出全链路)
2. 任务详情从 3 tab 扩到 13 tab(sessions/overview/graph/broadcast/findings/intelligence/retests/traffic/files/assets/coverage/intercept/report)
3. chat 升级为多会话自由对话(@提及 agent、附件、侧问);任务详情内另有任务域会话 tab
4. 新增图可视化:探索链路图(React Flow)、资产覆盖图(G6 v5,含折叠/分区/拓扑映射)
5. 流量查看全链路:全局/任务域流量历史 → exchange 详情 → 绑定为发现证据 → 证据查看器(大报文分页)→ 一键发 Repeater
6. 系统管理面补齐:Agent(含编辑器)、MCP、技能、工具、通知、拦截规则+审批记录、日志实时 tail、系统设置
7. 新页面延续 Phase 1 风格(slate+emerald、dark class、zustand store、vitest store 测试),路由 React.lazy 分包

## 4. 非目标(明确不做)

1. **i18n 体系**:不移植 i18next 与 3000+ 条哈希词条,文案中文硬编码(与 Phase 1 一致;上游 zh 词表作为文案参照)
2. **radix/shadcn 组件体系**:不引入;无障碍性做到桌面可用即可
3. **3 处服务器部署特性**:在线更新卡片(桌面版已禁用 selfupdate,设置页显示"桌面版不支持在线更新"静态说明)、HTTP Basic Auth 卡片(桌面只监听 127.0.0.1)、反向代理网关中间件
4. **虚拟滚动**:上游也没有,列表全量渲染(与上游行为一致)
5. **像素级视觉对齐**:桌面版用自己的 slate+emerald 设计系统,对齐的是功能与交互
6. **后端改动**:上游 Go 包零改动;324 条 API 全部现成(`desktop_extras.go` 模式仅在发现缺口时允许增量新文件)
7. 不移植死依赖:graphin、d3-geo、topojson

## 5. 反目标(做了就算错)

- 为"对齐"引入 React 19、i18next、radix-ui、CodeMirror 等重依赖
- 把上游 4000 行单文件页面原样平移成桌面版巨型文件(按组件/store 拆分,单文件软上限约 600 行)
- 动 `db/`、`server/` 存量文件,破坏 Phase 1 验收钉子(SQL 方言 grep、selfupdate 禁用、boot 测试)
- 在前端存明文密钥/绕过 JWT 鉴权

## 6. 约束

- 技术栈:React 18.3 + TS strict + Vite 5 + Tailwind 3(darkMode class)+ zustand 4 + react-router 6 + vitest 2;AGPL-3.0 既有合规不变
- **新增运行时依赖仅 4 个**:`@xyflow/react`、`@antv/g6`、`recharts`(dashboard 图表,上游同款)、`@dnd-kit/core`+`@dnd-kit/sortable`(任务分类拖拽,上游同款)
- 代码高亮不引入 CodeMirror:只读场景用轻量 `CodeBlock`(等宽 pre + 行号 + JSON 美化 + HTTP 报文分段着色);编辑场景用 textarea(与上游 skills/workspace 页做法一致)
- SSE:沿用 Phase 1 `openSSE`(`?token=` 鉴权),新增两处消费:任务活动流(`Last-Event-ID` 断点续传)与日志 tail(环形缓冲 3000 行、可暂停)
- 数据获取:无 react-query,沿用 store action + useEffect 模式;轮询页面(dashboard/任务列表)沿用上游轮询间隔
- 每个 store/关键纯函数先测后码(vitest,fetch/EventSource stub 按 Phase 1 方式);每任务至少一次提交,消息 `feat|fix|refactor(scope): 中文描述`
- 提交纪律与二开边界同 `docs/FORK.md`:上游 Go 包零改动,diff 审查以 fork 边界为准
- **上游对照基线钉死 commit `6997a46`**(= tag v0.3.30 = 当前 upstream/main HEAD)。所有页面对照、行数参照、"交互等价"验收以此 commit 为唯一事实源;事实源取 `git -C <repo> show 6997a46:web/<path>`(Temp 解包镜像可能被系统清理,不算事实源,可随时用 `git archive 6997a46 web` 重新解包)
- **Markdown 渲染不引入 react-markdown**:扩展 Phase 1 已有的 `markdown.tsx` 渲染器,补齐 GFM 必需子集(表格/删除线/任务列表/自动链接/代码块),沿用 `.markdown-body` 样式。理由:与"手写精简"决策一致,Phase 1 渲染器已在生产使用;上游消费场景(chat 正文/报告/发现详情)均为 LLM 生成的标准 markdown,自研覆盖足够(作者裁定,见 §9 升级通道)

## 7. 总体设计

### 7.1 基建层(先行任务,所有页面消费)

- **`components/common/` 手写组件集**(约 14 个):`Modal`、`Drawer`(右侧滑出,上游 sheet 的替代)、`Tabs`、`Switch`、`Select`、`Popover`、`DropdownMenu`、`Tooltip`、`ConfirmDialog`、`Toast`(zustand 驱动,替代内联红字)、`EmptyState`、`Pagination`、`DebouncedSearch`、`CodeBlock`;另把 `StatusBadge` 从 DashboardPage 上移
- **`lib/` 增补**:`types.ts`(自上游 types.ts 1999 行裁剪移植,只留实际消费的领域类型)、`download.ts`(blob 下载/文件名解析)、`formatters.ts`(日期/时长/字节/token 数)、`company-scope.ts`(scope DSL 文本↔规则,移植上游)
- **路由**:全部页面组件 React.lazy + Suspense;路由表集中声明
- **表格模式**:维持 Phase 1 原生 table 风格,补排序(localStorage 偏好,移植上游 sort-preference 逻辑)与行点击;不引入 TanStack Table

### 7.2 页面清单与依赖序(实施顺序≈此序)

**批次 A:任务域核心**
| # | 页面/tab | 上游参照(行数) | 关键 API |
|---|---|---|---|
| 1 | 任务列表升级(归档抽屉/分类拖拽分组/模板/批量控制/分页) | tasks/page.tsx(4181) | /tasks、/task-archives、/task-categories、/task-templates、control/batch |
| 2 | 任务详情外壳(13 tab 架构、?tab= URL 同步、头部摘要+控制) | detail/page.tsx(559) | /tasks/{id} |
| 3 | sessions tab(会话树、SSE 活动流、审批卡、意图控制)——最重 | sessions-tab(2279) | SSE /exploration/activity/stream、/exploration/activity/*、intents control |
| 4 | overview tab 增强(目标/约束/范围卡、意图重跑、token 按模型) | overview-tab(1354) | goals/constraints/scope、intents/rerun、tokens/usage |
| 5 | graph tab(探索链路,React Flow 只读+节点详情) | exploration-graph(741) | /exploration/graph?task |
| 6 | broadcast tab(播报板分页事件流) | broadcast-tab(773) | /exploration/nodes |
| 7 | intelligence tab(凭据/线索/敏感数据、凭据重试、关联流量) | IntelligencePanel(497) | /tasks/{id}/intelligence/* |
| 8 | retests tab + report tab(复测面板/报告查看复制) | retests(246)/report(92) | findings retests、/report?task |
| 9 | files tab(目录树+文本/HTTP 预览+打包下载) | files-tab(366) | /tasks/{id}/files* |
| 10 | assets tab(类型二级 tab、DSL 搜索、scope 批量导入) | assets-tab(787) | /tasks/{id}/assets*、/assets?dsl |
| 11 | coverage tab(G6 覆盖图:折叠/分区/节点抽屉/拓扑映射 agent) | coverage-graph-tab(1348) | /tasks/{id}/coverage-graph、asset-refs、topology-mapping |
| 12 | intercept tab(任务域审批记录) | intercept-tab(7)+ApprovalRecords | /intercept/task/{taskId} |

**批次 B:漏洞与流量域**
| # | 页面/组件 | 上游参照 | 关键 API |
|---|---|---|---|
| 13 | findings 三视图升级(列表/资产树/归并 case)+ 复测 + 深挖 + CSV 导出 | findings/page(1399) | /exploration/findings*、retests、export |
| 14 | 证据流量组件族(evidence-viewer 大报文分页/picker/link-dialog/role-note 乐观锁编辑) | 5 组件(~2000) | /exploration/findings/{id}/traffic* |
| 15 | findings 详情页(overview/lineage 两 tab,复用探索图) | detail/page(468) | /exploration/findings/{id}、generate-report |
| 16 | findings case 页(归并详情/成员移除/重生成) | case/page(253) | /exploration/finding-cases/{id} |
| 17 | 全局流量页(TrafficHistory:筛选/排序偏好/host 删除/发 Repeater) | traffic-history(961) | /traffic*、/traffic/exchange |
| 18 | Repeater(请求工作台,localStorage 持久化) | repeater/* | /repeater/send |
| 19 | commands 页(工具执行记录+统计) | commands/page(401) | /commands、/commands/stats |
| 20 | llm-records 页(录制回放) | llm-records/page(609) | /llm/records* |

**批次 C:资产与同步**
| # | 页面 | 上游参照 | 关键 API |
|---|---|---|---|
| 21 | 资产库(公司/类型 tab/DSL 搜索/情报面板) | assets/page(1344) | /assets*、/companies*、intelligence |
| 22 | ScopeSentry 同步 | sync/page(525) | /sync/scopesentry/* |
| 23 | 工作空间(文件管理) | workspace/page(395) | /workspace/* |

**批次 D:系统管理面**
| # | 页面 | 上游参照 | 关键 API |
|---|---|---|---|
| 24 | Agent 管理 + 编辑器(prompt/wrapup/triggers/可见性/配置) | agents 两页+AgentEditor(1465) | /agents*、/tools/{key} |
| 25 | MCP 管理(服务器 CRUD/工具刷新/可见性) | mcp/page(478) | /mcp*、visibility |
| 26 | 技能管理(目录树/文件编辑/上传 zip/用量/缺失) | skills/page(1336) | /skills* |
| 27 | 工具管理(开关/自定义 HTTP·JS·Python 工具+测试) | tools/page(984) | /tools*、custom |
| 28 | 通知渠道(5 类渠道+投递记录重试) | notify/page(610) | /notify/* |
| 29 | 拦截规则页(规则 CRUD/LLM 兜底 judge/工具范围)+ 审批记录页(待审批/历史/执行回放) | intercept/page(1150)+approvals(1271) | /intercept/*、/asset-intercept/rules |
| 30 | 日志页(SSE 实时 tail+历史回溯+暂停) | logs/page(274) | SSE /logs/stream、/logs/history |
| 31 | 系统设置大页(流量捕获/代理/代理池/出口 IP/MCP server/Python/搜索;更新卡为静态说明) | settings(1889)裁剪 | /settings*、proxy-pool、web-search |
| 32 | LLM 设置页升级(供应商/模型池/重试策略/活跃 profile 链) | llm/page(1012) | /llm*、retry-policy |
| 33 | chat 页升级(多会话/@提及/附件/侧问) | chat/page(1670) | /conversations*、side-questions |
| 34 | dashboard 升级(系统健康/发现/流量/token 图,recharts) | dashboard/page(1339) | /system/metrics、/tokens/* 等 |

(计划文档可将相邻小页合并成任务,总量控制在 18~22 个任务;上表为功能不可裁剪清单。)

**升级型页面策略(作者裁定)**:#31 设置、#32 LLM 设置、#33 chat、#34 dashboard 与 Phase 1 已交付页面重叠,采用**增量吸收**——保留 Phase 1 页面为基座,上游功能作为新分区/卡片并入同一页,不整页推翻(Phase 1 刚验收的成果不回退);仅当基座结构与上游差异过大导致拼贴不可维护时,才允许重构结构,且须在任务说明中记录理由。

### 7.3 复用与裁剪对照

- 上游 `use-side-questions`、`activity-merge`、`chat-mentions`、`schedule-display`(cron 人类可读)、`finding-severity`、`status` 等 lib 逻辑按语义移植进 `lib/`
- 附件上传:`/chat/upload?scope=session|task|staging` 三种 scope 均保留
- 下载类(files 打包、findings CSV、流量导出)统一走 `lib/download.ts`
- 乐观锁:证据流量 role/note 编辑带 `version`,并发冲突提示后刷新

## 8. Review Focus(验收钉子,计划必须逐条落测试/验证)

1. **SSE 断点续传**:sessions 活动流与日志 tail 断线重连后按 `Last-Event-ID` 不丢不重(单测:手动重放事件序列断言合并结果)
2. **G6/React Flow 在 WebView2 可用**:动态 `import("@antv/g6")` 打包不裂、两库 CSS 正确引入、真机冒烟出图
3. **巨型 tab 拆分不腐烂**:sessions tab 按"会话树/消息流/审批卡/输入区"拆组件+独立 store,单文件≤600 行
4. **乐观锁正确**:evidence traffic 并发编辑冲突路径有测试
5. **Phase 1 回归零破坏**:测试语义(作者裁定)——升级型任务允许随功能改写既有测试断言,但**行为覆盖面不得缩水**(原测试覆盖的每条用户可见行为,升级后仍须有测试覆盖);Phase 1 基建测试(api/sse 封装、authStore 状态机、boot、SQLite 迁移、selfupdate 禁用)原样保留且必须继续通过。判定方式:`npm test` 全绿 + `wails build` 成功 + 三钉子 grep/测试复核不回退
6. **依赖纪律**:`package.json` 新增依赖仅第 6 节列出的 4 项;grep 无 radix/i18next/codemirror/react-19 API

## 9. 留给实施者的裁量

- 各页内部组件拆分方式、store 粒度(每页一 store 或共用域 store)
- 上游交互细节的等价实现手段(如下拉多选可用 Popover+checkbox 组合)
- 任务合并/拆分与提交粒度
- 若发现上游某交互依赖 Next.js 特性无桌面等价物,允许降级实现并在任务说明中记录理由
- **Markdown 升级通道**:若自研渲染器在实施中遇到保真度缺口(嵌套表格/复杂 GFM 等)且补齐代价明显偏高,允许引入 `react-markdown`+`remark-gfm` 替换,但须在任务说明中记录缺口证据,并同步修订 §6 依赖清单与 §8 第 6 条 grep 验收
