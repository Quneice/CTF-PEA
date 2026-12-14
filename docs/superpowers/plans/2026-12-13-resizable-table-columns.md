# 表格列宽可拖拽 + 双击自适应 Implementation Plan

**Goal:** 为全项目数据表格提供统一的拖拽调宽与双击内容自适应能力，并按表格持久化列宽。

**Architecture:** 新增纯函数模块 `lib/tableWidths.ts` 负责比例计算与 localStorage 持久化；新增 `components/common/ResizableTable.tsx` 作为 `<table>` 的替代品，用表头边界的鼠标命中区 + 事件委托实现拖拽/双击，通过 `<colgroup>` 百分比 + `table-layout: fixed` 生效；各表格仅替换开闭标签并传唯一 `tableId`。

**Tech Stack:** React 18 + TypeScript + Tailwind CSS + Vitest + Testing Library (jsdom)

**Spec:** `docs/superpowers/specs/2026-12-13-resizable-table-columns-design.md`

## Global Constraints

- 工作目录：`frontend/`，命令均在此目录执行。
- 不执行 `git commit` / `git add`（用户未要求；仓库存在多会话并行改动）。
- 未调整过的表格必须与现在渲染完全一致：不渲染 `<colgroup>`、不设置 `table-layout`。
- 列宽以比例存储（数组和≈1），表格保持 `w-full`；持久化 key 为 `ctf-pentest.table-widths.<tableId>`。
- 每处接入必须传唯一 `tableId`；同一组件多处使用按列结构区分（如 `findings` / `findings:select`）。
- 保留现有截断类（徽章、chips）与 `overflow-x-auto` 外层；不重构表格内容结构。
- 排除文件：`components/settings/McpServerCard.tsx`、`components/settings/ProxyPoolCard.tsx`、`lib/markdown.tsx`、`components/common/Tabs.tsx`、`layouts/AppTabs.tsx`。
- 表头 `th` 数量变化（条件列开关）时丢弃持久化并回到自动布局。

## Review Focus

- 双击自适应的真实像素测量依赖浏览器布局，jsdom 用注入的 `measureFitWidth` 替代 → 由 Task 8 的真机冒烟覆盖（hover 光标、拖拽、双击、刷新保留）。
- 拖拽中组件卸载的监听器泄漏 → Task 2 增加「拖拽中卸载」测试。
- 条件列导致列数变化后的错位 → Task 2 增加列数变化重置测试。
- 首帧持久化恢复时的闪动 → 恢复逻辑用 `useLayoutEffect`。
- 表格无 `thead` 或隐藏时的事件处理 → `headerCells()` 返回空则所有交互 no-op，Task 2 覆盖空表头。

---

### Task 1: 列宽纯函数与持久化

**Files:**
- Create: `frontend/src/lib/tableWidths.ts`
- Test: `frontend/src/lib/__tests__/tableWidths.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const DEFAULT_MIN_COLUMN_WIDTH = 40;
  export function widthsFromPixels(pixels: number[]): number[] | null;
  export function resizeColumn(widths: number[], index: number, deltaRatio: number, minRatio: number): number[];
  export function storageKey(tableId: string): string; // `ctf-pentest.table-widths.${tableId}`
  export function loadTableWidths(tableId: string, columnCount: number): number[] | null;
  export function saveTableWidths(tableId: string, widths: number[]): void;
  export function clearTableWidths(tableId: string): void;
  ```
- `resizeColumn`：目标列加 `deltaRatio`，相邻列补偿；优先右邻，最后一列则用左邻；两列都不得低于 `minRatio`，`deltaRatio` 先被钳制到可行区间；返回新数组，单列时原样返回副本。
- `widthsFromPixels`：任一像素 ≤0 或总和 ≤0 返回 `null`；否则归一化为和为 1。
- `loadTableWidths`：JSON 形如 `{"version":1,"widths":[...]}`；长度必须等于 `columnCount`，每项为有限正数，总和在 [0.99, 1.01]，否则返回 `null`；解析异常/`localStorage` 抛错返回 `null`。
- `saveTableWidths` / `clearTableWidths`：`try/catch` 吞掉存储异常。

- [ ] **Step 1: 写失败测试** — 文件首行 `// @vitest-environment jsdom`。用例与断言：
  - `widthsFromPixels([100, 300, 100])` → `[0.2, 0.6, 0.2]`；`widthsFromPixels([0, 0])` → `null`。
  - `resizeColumn([0.5, 0.5], 0, 0.25, 0.1)` → `[0.75, 0.25]`；`resizeColumn([0.5, 0.5], 1, 0.25, 0.1)` → `[0.25, 0.75]`（左邻补偿）。
  - 最小宽度钳制：`resizeColumn([0.5, 0.5], 0, -0.45, 0.2)` → `[0.2, 0.8]`（右邻不能低于 0.2 时，目标只能到 0.2）。
  - `saveTableWidths('t', [0.3, 0.7])` 后 `loadTableWidths('t', 2)` 深等于 `[0.3, 0.7]`；`loadTableWidths('t', 3)` → `null`。
  - localStorage 写入 `not-json` 或 `{"widths":[0.3]}` → `loadTableWidths('t', 2)` 为 `null`。
  - `clearTableWidths('t')` 后 `loadTableWidths('t', 2)` 为 `null`。
- [ ] **Step 2: 运行并确认失败** — `npx vitest run src/lib/__tests__/tableWidths.test.ts`，预期模块不存在/全部失败。
- [ ] **Step 3: 实现 `tableWidths.ts`** — 按上述签名实现；`loadTableWidths` 内部归一化（除以总和）后返回。
- [ ] **Step 4: 运行并确认通过** — 同命令，预期全部通过。
- [ ] **Step 5: 类型检查** — `npx tsc --noEmit`，预期无输出。

---

### Task 2: ResizableTable 组件

**Files:**
- Create: `frontend/src/components/common/ResizableTable.tsx`
- Test: `frontend/src/components/common/__tests__/resizableTable.test.tsx`

**Interfaces:**
- Consumes: Task 1 的全部函数。
- Produces:
  ```ts
  export interface ResizableTableProps extends React.TableHTMLAttributes<HTMLTableElement> {
    tableId: string;
    minColumnWidth?: number; // 默认 DEFAULT_MIN_COLUMN_WIDTH
    measureFitWidth?: (table: HTMLTableElement, columnIndex: number) => number | null;
  }
  export default function ResizableTable(props: ResizableTableProps): JSX.Element;
  ```
  默认 `measureFitWidth`：离屏克隆 table（去掉 colgroup、`table-layout:auto; width:auto`），目标列单元格 `white-space:nowrap; overflow:visible; text-overflow:clip`，取 `thead tr:first-child th` 与 `tbody tr td`（跳过 `colSpan>1`）的最大 `getBoundingClientRect().width`，克隆节点用后即删。

**行为要点：**
- 渲染 `<table>`，原样透传 className/style/其它属性；`widths === null` 时不渲染 colgroup、`tableLayout` 不设置。
- `widths` 非空时渲染 `<colgroup>`（每列 `width: ${w*100}%`）并设置 `tableLayout: 'fixed'`。
- 挂载时 `useLayoutEffect`：若 `loadTableWidths(tableId, 列数)` 有效则设置；`列数=0` 时跳过。
- `useLayoutEffect` 每次渲染后校验列数：`>0` 且与 `widths.length` 不一致 → `setWidths(null)` + `clearTableWidths`。
- 命中区：`(event.target as Element).closest('th')` 且属于本表 `thead`，`clientX ∈ [rect.right - 6, rect.right]` → 列索引 `th.cellIndex`。
- `mousemove`（未拖拽时）命中 → `table.style.cursor='col-resize'`，否则清空；`mouseleave` 同样清空。
- `mousedown`（左键）命中 → `preventDefault`；若 `widths` 为空，先按当前各 `th` 的 `getBoundingClientRect().width` 经 `widthsFromPixels` 激活（总和 ≤0 则放弃）；记录 `{index, startX, base, tableWidth}` 并在 `document` 挂 `mousemove/mouseup`；拖拽中 `deltaRatio=(clientX-startX)/tableWidth`，`setWidths(resizeColumn(...))`。
- `mouseup` → 移除 document 监听、`saveTableWidths`、清 cursor；组件卸载时移除监听。
- `dblclick` 命中 → `preventDefault`；`base = widths ?? 激活结果`；`content = measureFitWidth(table, index)`；`delta = content/tableWidth - base[index]`；`setWidths(resizeColumn(base, index, delta, minRatio))` 并保存。
- 透传调用方传入的 `onMouseDown/onMouseMove/onMouseLeave/onDoubleClick`（先执行自身逻辑再调用）。
- 无 `thead`/空表头：所有交互 no-op，正常渲染 children。

- [ ] **Step 1: 写失败测试** — `// @vitest-environment jsdom`。辅助函数 `mockRect(el, left, width)` 覆盖元素 `getBoundingClientRect`。用例：
  1. 初始渲染 2 列，`table.querySelector('colgroup')` 为 `null`，`table.style.tableLayout` 为空。
  2. 拖拽：th0 宽 200、th1 宽 200、table 宽 400；`fireEvent.mouseDown(th0, {clientX: 198, button: 0})`；`fireEvent.mouseMove(document, {clientX: 248})`；`fireEvent.mouseUp(document)`；断言两个 `<col>` 的 `style.width` 为 `62.5%` / `37.5%`，且 `localStorage` 中 `ctf-pentest.table-widths.t` 可被 `loadTableWidths('t', 2)` 读回。
  3. 双击自适应：注入 `measureFitWidth={() => 300}`；`fireEvent.doubleClick(th0, {clientX: 198})`；断言列宽为 `75%` / `25%`。
  4. 持久化恢复：预先 `saveTableWidths('t2', [0.3, 0.7])`，渲染 2 列表格，断言 colgroup 立即存在且为 `30%` / `70%`。
  5. 列数变化：渲染 2 列并恢复持久化后 `rerender` 成 3 列，断言 colgroup 消失且 `loadTableWidths('t2', 2)` 为 `null`。
  6. 拖拽中卸载：mousedown 后 `unmount()`，再 `fireEvent.mouseMove(document, ...)` 不抛错。
  7. 窗宽/空表头：渲染无 thead 的 children，鼠标事件不抛错。
- [ ] **Step 2: 运行并确认失败** — `npx vitest run src/components/common/__tests__/resizableTable.test.tsx`，预期模块不存在。
- [ ] **Step 3: 实现 `ResizableTable.tsx`** — 按上述行为；使用 `useRef` 保存 document 监听与拖拽状态，`useLayoutEffect` 做恢复与列数校验。
- [ ] **Step 4: 运行并确认通过** — 同命令，预期 7 个用例全过。
- [ ] **Step 5: 类型检查** — `npx tsc --noEmit`，预期无输出。

---

### Task 3: 接入发现与资产表格

**Files:**
- Modify: `frontend/src/components/finding/FindingsTable.tsx`
- Modify: `frontend/src/components/task/assets/AssetTable.tsx`
- Modify: `frontend/src/components/asset/AssetLibraryTree.tsx`
- Test: `frontend/src/components/finding/__tests__/findingsTable.test.tsx`、`frontend/src/components/task/assets/__tests__/AssetTable.test.tsx`（存在则跑）

**Interfaces:**
- Consumes: `ResizableTable`（Task 2）。

**改动：**
- `FindingsTable`：`<table>` → `<ResizableTable tableId={selection ? 'findings:select' : 'findings'} ...>`；名称列 `<p className="truncate font-medium">` 加 `title={f.name}`，摘要列加 `title={f.summary}`。
- `AssetTable`：`<ResizableTable tableId={`assets:${kind}`} ...>`；保留来源/ops 徽章的截断。
- `AssetLibraryTree`：删除 `table-fixed` 与 `<colgroup>`（9 个 `<col>`），`<table>` → `<ResizableTable tableId="asset-library" ...>`；列宽交给组件管理。

- [ ] **Step 1: 修改三个文件的 table 开闭标签与上述细节** — 不改列内容结构。
- [ ] **Step 2: 跑相关测试** — `npx vitest run src/components/finding src/components/task/assets src/components/asset`，预期与修改前相同的通过集合（先记录基线，若既有失败仅允许基线内）。
- [ ] **Step 3: 类型检查** — `npx tsc --noEmit`。

---

### Task 4: 接入流量与审批表格

**Files:**
- Modify: `frontend/src/components/traffic/TrafficHistory.tsx`
- Modify: `frontend/src/components/traffic/TrafficPickerDialog.tsx`
- Modify: `frontend/src/components/traffic/TrafficStats.tsx`
- Modify: `frontend/src/components/intercept/ApprovalRecords.tsx`

**改动：** 四个文件分别用 `tableId="traffic-history"`、`"traffic-picker"`、`"traffic-stats"`、`"approval-records"`；`ApprovalRecords` 的移动端表格（第二处）用 `"approval-records-mobile"`。

- [ ] **Step 1: 修改 table 标签**。
- [ ] **Step 2: 跑测试** — `npx vitest run src/components/traffic src/components/intercept`。
- [ ] **Step 3: 类型检查** — `npx tsc --noEmit`。

---

### Task 5: 接入渗透工具与 Fuzz 表格

**Files:**
- Modify: `frontend/src/components/pentest/DictionaryManager.tsx`
- Modify: `frontend/src/components/pentest/PentestResultTable.tsx`
- Modify: `frontend/src/components/pentest/panels/HTTPHeadersPanel.tsx`
- Modify: `frontend/src/components/fuzzer/FuzzResultsTable.tsx`
- Modify: `frontend/src/components/fuzzer/FuzzCaptchaPanel.tsx`

**Interfaces:**
- `PentestResultTable` 新增可选 `tableId?: string`；默认 `pentest:${columns.map((c) => c.key).join('.')}`，用 `ResizableTable` 替换内部 `<table>`。

**改动：**
- `DictionaryManager`：删除三个 `<th>` 的 `w-[30%] / w-[40%] / w-[22%]`；`<ResizableTable tableId="dict-entries">`。
- `PentestResultTable` / `HTTPHeadersPanel` / `FuzzResultsTable` / `FuzzCaptchaPanel`：分别 `tableId` 为上述派生值 / `"http-headers"` / `"fuzz-results"` / `"fuzz-captcha"`。

- [ ] **Step 1: 修改五个文件**。
- [ ] **Step 2: 跑测试** — `npx vitest run src/components/pentest src/components/fuzzer src/pages/__tests__/pentestToolsPage.test.tsx`。
- [ ] **Step 3: 类型检查** — `npx tsc --noEmit`。

---

### Task 6: 接入任务详情与全局组件表格

**Files:**
- Modify: `frontend/src/components/intelligence/IntelligencePanel.tsx`（移除 `table-fixed` 与百分比 `th` 宽度）
- Modify: `frontend/src/components/task/files/FileTree.tsx`（移除 `table-fixed`，保留大小/时间/操作列宽）
- Modify: `frontend/src/components/task/overview/IntentTable.tsx`
- Modify: `frontend/src/components/task/overview/TokenByModelTable.tsx`
- Modify: `frontend/src/components/task/AssetOpsTab.tsx`
- Modify: `frontend/src/components/nday/PocDetailCard.tsx`
- Modify: `frontend/src/components/nday/PocLibraryPanel.tsx`
- Modify: `frontend/src/components/notify/DeliveryList.tsx`
- Modify: `frontend/src/components/llm/InflightCard.tsx`

**tableId：** `intelligence`、`task-files`、`task-intents`、`token-by-model`、`asset-ops`、`poc-detail`、`poc-library`、`notify-deliveries`、`llm-inflight`。

- [ ] **Step 1: 修改九个文件**。
- [ ] **Step 2: 跑测试** — `npx vitest run src/components/task src/components/intelligence src/components/nday src/components/notify src/components/llm`。
- [ ] **Step 3: 类型检查** — `npx tsc --noEmit`。

---

### Task 7: 接入列表页表格

**Files:**
- Modify: `frontend/src/pages/CommandsPage.tsx`（`commands`）
- Modify: `frontend/src/pages/SchedulesPage.tsx`（`schedules`）
- Modify: `frontend/src/pages/WorkspacePage.tsx`（`workspace`）
- Modify: `frontend/src/pages/LlmRecordsPage.tsx`（`llm-records`）
- Modify: `frontend/src/pages/InterceptPage.tsx`（`intercept-rules`）
- Modify: `frontend/src/pages/InterceptAssetsPage.tsx`（`intercept-assets`）
- Modify: `frontend/src/pages/SyncPage.tsx`（`sync-rules`）
- Modify: `frontend/src/pages/AssetCredentialsPage.tsx`（`asset-credentials`）
- Modify: `frontend/src/pages/AccessPathsPage.tsx`（`access-paths`）

- [ ] **Step 1: 修改九个页面**。
- [ ] **Step 2: 跑测试** — `npx vitest run src/pages/__tests__`，以修改前基线为准。
- [ ] **Step 3: 类型检查** — `npx tsc --noEmit`。

---

### Task 8: 全量验证与重新打包 exe

**Files:** 无源码改动（仅验证与构建产物）。

- [ ] **Step 1: 全量前端测试** — `npx vitest run`，与基线对比；存量 flake（`taskDetailTabs` 等）允许一致失败，新增失败必须修复。
- [ ] **Step 2: 生产前端构建** — `npm run build`，预期 tsc + vite 成功。
- [ ] **Step 3: 重新打包桌面 exe** — 仓库根：若 `build/bin/CTF-PENTEST.exe` 正被运行，先重命名为
  `build/bin/CTF-PENTEST.exe.$(date +%Y%m%d-%H%M%S).bak`，再 `wails build`，预期产出
  `build/bin/CTF-PENTEST.exe` 且时间戳更新。
- [ ] **Step 4: 说明真机冒烟清单** — 打开发现/资产/流量表：hover 表头右边界出现调整光标；拖拽实时生效；双击边界按内容贴合；重启应用后列宽保留；窗口缩放不破版。
