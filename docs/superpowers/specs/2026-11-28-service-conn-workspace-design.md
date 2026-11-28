# 服务连接测试台多协议工作区设计（2026-11-28）

## 背景

当前 `frontend/src/components/pentest/panels/ServiceConnPanel.tsx` 只有
“工具表单 + raw 终端”：nc/TCP 连接、发送/仅收取/Hex/关闭会话已可用，但页面没有
CTF-NET `ServiceConnWorkspace` 的协议导航与协议表单框架。

CTF-NET 参考实现：

- `frontend/src/components/serviceconn/ServiceConnWorkspace.tsx`：左侧协议树 + 右侧
  协议卡片/表单/输出；nc 为唯一真实后端，其余协议为占位表单。
- `frontend/src/components/serviceconn/protocols.ts`：7 组约 40 个协议，含默认端口、
  图标、真实标记与字段声明。

## 目标 / 非目标

目标：

- 把 `ServiceConnPanel` 重做为左右两栏工作区：
  - 左侧：按“交互终端 / 数据库 / 远程执行 / 图形连接 / 中间件管理 / 邮件收发 / 其他”
    分组、可折叠、选中高亮；每项带图标与“可用 / 未开放”徽标；底部“连接档案”禁用入口。
  - 右侧：当前协议卡片（图标、名称、状态、默认端口）+ 表单 + 输出。
  - nc/TCP：继续走现有 `PentestToolForm` → sidecar 任务 → `SessionTerminal`
    （发送、仅收取、Hex、关闭）；保留 `JobConsole` 显示连接阶段。
  - 非 nc：协议族通用占位表单（主机/端口/用户名/密码/超时，数据库加库名、
    邮件加 SSL、远程执行加命令等），提交只显示“连接引擎尚未开放”，不创建任务。
- 后端零改动；nc 参数仍为 host/port/timeout/banner_wait。

非目标：

- 不实现 SSH/MySQL/Redis 等真实协议后端。
- 不做连接档案存储/复用、监听模式、WebSocket 双向终端。
- 不改变 sidecar 会话 REST 契约。

## 方案（选用）

在 `frontend/src/components/pentest/` 下新增：

1. `serviceConnProtocols.ts`：从 CTF-NET `protocols.ts` 移植协议清单，类型适配当前
   `PentestParam`（str/int/bool/password/select），并增加 label/placeholder/help。
2. `ServiceConnProtocolForm.tsx`：占位协议表单（两列布局、默认值、必填校验），
   提交回调只触发占位提示。
3. 重写 `panels/ServiceConnPanel.tsx`：左侧协议树 + 右侧协议卡片/表单/输出；
   nc 复用 `PentestToolForm` + `SessionTerminal`/`JobConsole`。
4. 图标使用 `lucide-react` 直接导入（Terminal/Database/Server/Mail/Monitor 等），
   不引入 CTF-NET 的 `getIcon` 字符串映射。

### 备选

- **只加协议下拉框**：改动小，但没有 CTF-NET 的分组导航/占位表单/状态徽标，不能算
  “参考 CTF-NET 实现”，且后续点亮协议时落点不稳定。
- **完整移植 CTF-NET 的 DynamicForm/OutputPanel**：与当前项目的 `PentestToolForm`、
  `SessionTerminal`、任务状态机重复，收益低。

## 交互细节

- 切换协议时重置该协议的占位表单并清空提示；切回 nc 时保留当前 job/session 展示。
- 占位协议提交按钮为“提交”，nc 为“连接”；“连接档案”按钮禁用并带 tooltip。
- 窄窗口下两栏改为上下堆叠（`flex-col lg:flex-row`），保证桌面与窄屏可用。
- 不改变现有 `onRun`/`onCancel`/`job` props，详情页无需改动。

## 验证

- 现有 `serviceConnPanel.test.tsx` 的连接/发送/Hex/关闭用例保持通过。
- 新增用例：协议分组与徽标出现；切换 SSH 显示默认端口 22 与占位字段；提交显示
  “连接引擎尚未开放”；切回 nc 恢复真实表单。
- `npx tsc --noEmit`、前端全量测试、Wails 重建。
- 后端 `go test ./internal/pentesttools/...` 不受影响。
