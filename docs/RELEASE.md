# RELEASE — CTF-PENTEST

## 构建

```bash
# 前置:Go(go.mod 版本)、Node + npm、Wails CLI(wails v2)
cd frontend && npm install --legacy-peer-deps && cd ..
wails build -ldflags "-X github.com/Quneice/CTF-PEA/server.BuildVersion=v0.3.30-ctf-pentest.3"
# 产物:build/bin/CTF-PENTEST.exe(WebView2 壳,无 CGO,无外部运行时依赖)
```

- 版本号规则:`v<基线版本>-ctf-pentest.<序号>`。代码内默认值在
  `server/server.go` 的 `BuildVersion`;发布时以 `-ldflags` 覆盖,两处保持一致。
  (Phase 1 = `ctf-pentest.1`,Phase 2 = `ctf-pentest.2`,本次更名 = `ctf-pentest.3`。)
- 验证版本:启动后 `GET /api/version`(需登录)应返回注入的版本号
  (`/api/health` 仅 `{ok:true}` 不带版本;MCP serverInfo 同源 BuildVersion)。
- `server/webui_embed.go`(`//go:build embedui` 标签门控)在桌面构建中**不参与
  编译**,与 Wails 自带的 `frontend/dist` embed 不冲突;服务端构建时保留原样即可。

## 数据与目录

| 内容 | 位置 |
|------|------|
| 数据库 | `%APPDATA%/CTF-PENTEST/ctf-pentest.db`(SQLite WAL) |
| JWT 密钥 | `%APPDATA%/CTF-PENTEST-keys/jwt.key`(首启生成) |
| skills 解压 | `%APPDATA%/CTF-PENTEST/skills`(内嵌资源,版本标记触发重解压) |
| 流量代理 | `127.0.0.1:18888` |
| 后端 API | `127.0.0.1:18887`(仅本机回环) |

全新空库:与 Docker 部署的数据彻底独立,不存在迁移关系。

## 冒烟清单(每次发版过一遍)

> 真机冒烟**需用户在桌面环境执行**。执行前先退出正在运行的
> CTF-PENTEST(释放 18887 端口),并使用干净用户目录
> (新 Windows 用户或清空 `%APPDATA%/CTF-PENTEST`),双击 `build/bin/CTF-PENTEST.exe`。

基础链路(Phase 1 继承):

- [ ] **初始化**:首启进入 **设置密码** 页;设密码后直接进主界面
- [ ] 重启应用 → 直接进入 **登录** 页;`/api/auth/status` 返回 `initialized:true`
- [ ] **LLM 配置**(`/settings` 顶部卡 → `/settings/llm`):新建配置(名称/格式/base_url/model/api_key)→ 测试连通 → 激活
- [ ] **运行环境**:设置页面板正确显示 node/npx/python/curl 安装状态
- [ ] 关闭窗口优雅退出:进程结束,数据目录无 `.lock`/`.tmp` 残留;重启正常加载

Phase 2 全链路:

- [ ] **仪表盘**:统计卡片/token usage 图出图;轮询运行不报错(5s/15s 双频)
- [ ] **LLM 设置**:供应商/模型池开关/重试策略可见可改;profile 的 priority/池排除可编辑
- [ ] **建任务**:新建向导带 scope(root_domain/ip/cidr/keyword);列表客户端分页(20/页)/筛选;
      批量条仅「暂停/恢复」(无「停止」,与 server 契约一致);归档列表真服务端分页
- [ ] **运行任务 — 会话流**:任务详情 → 会话 tab 实时流输出可见;侧问入口可用;
      意图级控制(pause 需 reason,hard 删除二次确认)
- [ ] **总览 tab**:goals 增删改;scope 卡编辑;LLM profile 链编辑(增删排序,
      空链显式保存恢复兜底)
- [ ] **拦截审批**:任务域「拦截审批」tab 与 `/intercept/approvals` 打开;allow/deny 可下发;历史筛选可用
- [ ] **发现三视图**:任务详情「发现」tab 列表/分组/资产树三视图切换正常;
      全局 `/findings` 可见可筛选
- [ ] **漏洞详情**:探索链路/lineage 出图;证据流量绑定(traffic_id)后查看器出请求/响应;
      case 页重生成、生成报告(202 异步后自动重拉);复测面板轮询
- [ ] **报告 tab**:任务详情「报告」tab 打开无空白
- [ ] **覆盖图**:任务详情「资产覆盖图」tab 出图,分组折叠展开正常
- [ ] **流量**:任务详情「流量」tab 历史;全局 `/traffic` 页打开;
      `/repeater` 重发工作台(覆盖式 seed)出响应
- [ ] **导出**:findings 列表导出 CSV(筛选范围/全部/选中三种 scope);漏洞报告导出
- [ ] **日志页**:实时流滚动;「历史」按 before 翻页回看无缺口
- [ ] **系统页打开无空白**:`/agents`(+详情编辑器/触发器/wrapup/可见性)、`/mcp`、
      `/skills`、`/tools`(自定义工具四类 kind)、`/notify`(渠道/投递记录/可见性)、
      `/intercept`(judge/工具配置/资产规则)、`/schedules`(run-now/命令统计)、
      `/commands`、`/sync`、`/workspace`、`/assets`、`/llm-records`
- [ ] **系统设置**:`/settings` 顶部卡 → `/system/settings`:代理设置/出口 IP 检测(10s 轮询门控)/MCP settings+tokens
- [ ] **chat 多会话自由对话**(`/chat`,非任务域):新建/切换/重命名/置顶/profile 选择;
      消息流式输出;@提及高亮;附件上传;Enter 发送策略切换;侧问会话
- [ ] **退出**:关闭窗口优雅退出,重启正常加载(数据保留)

## Phase 2 验收记录(2026-11-23)

自动化机械钉子(本机构建验证,全部通过):

- `cd frontend && npm test`:77 个测试文件 833/833 全绿
- `cd frontend && npm run build`:tsc + vite 通过(仅既有 chunk >500kB 警告)
- `go test ./desktop/ ./db/`:全绿;`go vet ./desktop/ ./db/` 干净
- SQL 方言 grep(`db/` 非 test 的 Go 文件):无可执行 PG 方言(`$N`/`::cast`/`SKIP LOCKED`/pgx 导入);
  原始 grep 5 处命中均为注释(历史对照说明),代码路径零命中
- `selfupdate.Bootstrap`:仅 `selfupdate/bootstrap.go` 定义,包外无调用
  (`server/update.go` 仅注释提及)
- 依赖纪律:无 radix-ui/i18next/@codemirror/react-markdown/react-window;
  react/react-dom 仍 18.x;Phase 2 新依赖 @xyflow/react、@antv/g6、recharts、
  @dnd-kit/core、@dnd-kit/sortable 五项就位
- 单文件行数:`frontend/src` 除 `lib/types.ts`(1062 行,纯类型声明,Task 1 已记录例外)外无 >600 行文件
- `wails build -ldflags "…BuildVersion=v0.3.30-ctf-pentest.3"` 成功,
  产物 `build/bin/CTF-PENTEST.exe`,二进制含 `.3` 版本串且 `.2`/`.1` 串清零

以上未覆盖的真机项即上方两份 checklist,留待用户桌面环境执行。

## 升级与回归要点

见 `docs/FORK.md`。每次升级后必须重跑:

```bash
go test ./db/ ./agent/ ./server/ ./desktop/ -count=1
cd frontend && npm test
```

- `db/` 冲突以 **SQLite 方言**为准(`?N` 占位符,禁 `$N`/`::cast`/`FOR UPDATE`)
- `selfupdate` 相关 merge 产物继续禁用/删除
- 新增 API 端点:前端在 Phase 2 计划中按页挂接,后端无需改动
