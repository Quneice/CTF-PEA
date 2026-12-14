# 表格列宽可拖拽 + 双击自适应 设计

- 日期：2026-12-13
- 状态：待确认
- 范围：`frontend/src` 下所有数据列表表格

## 背景与意图

当前项目没有统一表格组件，39 个文件各自手写 `<table>`。长文本主要靠
`max-w-* + truncate` 截断（如发现表的名称/摘要、流量 URL），固定列宽则用
`table-fixed + colgroup`（资产库、情报、文件树）。用户无法调整列宽，长内容
只能看到一部分。

目标：给整个项目的数据表格加一套统一的列宽交互——**拖拽列边界调宽、双击边界
按内容自适应**，并记住用户调过的列宽。

## 方案取舍

- **A 自动列宽 + 换行**：去掉截断、长文本换行。内容全可见，但行高失控、表格
  变松，已弃用。
- **B 列宽可拖拽 + 双击自适应（采用）**：保持现有紧凑外观，用户按需调宽；
  双击自动贴合内容宽度；列宽持久化。
- **C 仅悬停提示**：改动最小，但不能真正查看全文，已弃用。

## 目标 / 非目标

目标：

1. 数据表格的每个表头列边界可拖拽调整宽度，鼠标靠近时显示 `col-resize` 光标。
2. 双击列边界，该列按内容最大宽度自适应。
3. 调整后的列宽按表格持久化（localStorage），刷新/重进页面仍生效。
4. 未调整过的表格保持现有渲染行为（自动布局、随容器伸缩）。
5. 全项目数据表格统一接入，各表外观与功能零回归。

非目标：

- 不做行高调整、单元格编辑、列显示/隐藏、列排序。
- 不改设置页/表单里的纯布局小表格（如 MCP 服务器卡、代理池卡）与 markdown 表格。
- 不做触摸手势、键盘调宽；桌面端鼠标交互即可（可后续补 a11y）。

## 技术设计

### 组件

新增 `frontend/src/components/common/ResizableTable.tsx`：

- 作为 `<table>` 的直接替代品使用：
  ```tsx
  <ResizableTable tableId="findings" className="w-full text-sm">
    <thead>…</thead>
    <tbody>…</tbody>
  </ResizableTable>
  ```
- 内部渲染 `<table>`；未激活时与普通 table 完全一致。
- **事件委托**：在 table 上监听 `mousemove` / `mousedown` / `dblclick`，
  用 `event.target.closest('th')` 定位表头，不要求每个 `<th>` 改造，接入只需
  替换 `<table>` 开闭标签（约 30 处）。

新增 `frontend/src/lib/tableWidths.ts`：

- 列宽持久化：`loadTableWidths(tableId, columnCount)` /
  `saveTableWidths(tableId, widths)`，key 形如
  `ctf-pentest.table-widths.<tableId>`，存比例数组（总和 1）；列数不一致时丢弃。
- 纯计算函数：拖拽比例换算、最小宽度钳制、贴合比例计算（便于单测）。

### 列宽模型

- 使用**比例**而非像素：`<colgroup><col style="width: 37.5%">…`，配合
  `table-layout: fixed`，表格保持 `w-full`、随容器伸缩不破版。
- **未调整过的表格不渲染 colgroup、不强制 fixed**，维持现状（原生自动布局）。
  首次拖拽或双击时，先量当前各列渲染宽度换算成比例，激活 fixed 布局。
- 拖拽时目标列与右侧相邻列做比例补偿（右边界列则与左侧相邻列补偿），
  两列各自不低于最小宽度（默认 40px 对应的比例；复选框/序号列可传 `minWidth`）。
- 双击自适应：离屏克隆当前 table → `table-layout:auto; width:auto`，目标列
  单元格 `white-space:nowrap` 且取消 truncate/overflow 裁剪，读取该列
  最大 `getBoundingClientRect().width`，换算成比例后写回（同样做相邻列补偿）。

### 交互细节

- 命中区：表头右边界向内 6px；`mousemove` 命中时 table 光标设为 `col-resize`。
- 拖拽：`mousedown` 后挂 `document` 级 `mousemove`/`mouseup`，`preventDefault`
  防止选中文本，`body` 加 `cursor: col-resize; user-select: none`，松开移除。
- 双击：同一命中区，`preventDefault` 后执行自适应。
- 表格数据刷新/分页不重置宽度；`th` 数量变化（如条件列开关）视为列结构变化，
  丢弃持久化并回到自动布局，避免错位。

### 持久化

- key 按调用点传入的 `tableId`（同一文件多个表格需不同 id，如
  `assets:app`、`assets:service`）。
- 恢复时机：挂载时若比例数量与 `th` 数量一致且合法（0<w<1），直接以 fixed
  布局渲染持久化列宽；否则不干预。
- 写入时机：拖拽结束（mouseup）、双击自适应后。

## 接入清单

数据表格（改为 `<ResizableTable>`）：

| 文件 | 表格 / 说明 |
| --- | --- |
| `components/finding/FindingsTable.tsx` | 漏洞列表（名称/摘要当前截断且无提示） |
| `components/task/assets/AssetTable.tsx` | 六类资产表 |
| `components/asset/AssetLibraryTree.tsx` | 资产库（现 table-fixed + colgroup） |
| `components/intercept/ApprovalRecords.tsx` | 审批记录（桌面/移动两套表） |
| `components/traffic/TrafficHistory.tsx` | 流量历史 |
| `components/traffic/TrafficPickerDialog.tsx` | 流量选择 |
| `components/traffic/TrafficStats.tsx` | 流量统计 |
| `components/intelligence/IntelligencePanel.tsx` | 情报（现 table-fixed） |
| `components/task/files/FileTree.tsx` | 文件树（现 table-fixed） |
| `components/task/overview/IntentTable.tsx` | 意图表 |
| `components/task/overview/TokenByModelTable.tsx` | Token 统计 |
| `components/task/AssetOpsTab.tsx` | 资产运营表 |
| `components/fuzzer/FuzzResultsTable.tsx` | Fuzz 结果 |
| `components/fuzzer/FuzzCaptchaPanel.tsx` | 验证码样本 |
| `components/nday/PocDetailCard.tsx` | PoC 执行明细 |
| `components/nday/PocLibraryPanel.tsx` | PoC 库 |
| `components/notify/DeliveryList.tsx` | 通知投递 |
| `components/llm/InflightCard.tsx` | 进行中请求 |
| `components/pentest/DictionaryManager.tsx` | 字典管理（现固定百分比列宽） |
| `components/pentest/panels/HTTPHeadersPanel.tsx` | Header/Value |
| `components/pentest/PentestResultTable.tsx` | 渗透工具结果通用表 |
| `pages/CommandsPage.tsx` | 命令审计 |
| `pages/SchedulesPage.tsx` | 调度 |
| `pages/WorkspacePage.tsx` | 工作区文件 |
| `pages/InterceptPage.tsx` | 拦截规则 |
| `pages/InterceptAssetsPage.tsx` | 拦截资产 |
| `pages/SyncPage.tsx` | 同步规则 |
| `pages/LlmRecordsPage.tsx` | LLM 记录 |
| `pages/AssetCredentialsPage.tsx` | 凭据 |
| `pages/AccessPathsPage.tsx` | 访问路径 |

排除：`settings/McpServerCard.tsx`、`settings/ProxyPoolCard.tsx`、
`lib/markdown.tsx`（布局/渲染用途）；`common/Tabs.tsx`、`layouts/AppTabs.tsx`
无数据表格。

说明：截断单元格（如资产来源徽章、chips）本身不在本次移除，列调宽后可见更多；
双击自适应会把该列撑到内容最大宽度。`FindingsTable` 名称/摘要列补充 `title`
作为兜底提示。

## 验证

自动化：

- `tableWidths` 纯函数单测：比例换算、最小宽度钳制、相邻补偿、列数不匹配丢弃。
- `ResizableTable` 组件测试（jsdom，mock `getBoundingClientRect`）：
  初次渲染不改变表格；拖拽后 colgroup 比例变化；双击调用自适应并写 localStorage；
  重新挂载恢复列宽；列数变化丢弃持久化。
- `npx tsc --noEmit`、相关 vitest、`npm run build`。

人工（需用户桌面环境）：

- 发现表/资产表/流量表：hover 表头边界出现调整光标；拖拽实时生效；双击按内容
  贴合；刷新页面后列宽保留；窗口缩放不破版。

## 风险

- jsdom 无布局引擎，拖拽/贴合的真实像素效果无法在单测验证，需要一次真机冒烟。
- 双击贴合使用离屏克隆，复杂单元格（内嵌按钮/下拉）克隆仅用于测量，不影响交互。
- 条件列导致列数变化时重置列宽（可接受，避免错位）。
