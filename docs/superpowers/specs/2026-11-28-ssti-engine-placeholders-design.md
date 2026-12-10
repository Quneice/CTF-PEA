# SSTI 引擎占位符补齐设计（2026-11-28）

## 背景

CTF-NET 的 `internal/tools/web/ssti_base.go` 通过 `init()` 注册 19 个 SSTI 引擎占位符
（AngularJS / Django / EJS / ERB / FreeMarker / Go / Groovy / Handlebars / Mako /
Nunjucks / Pug / Razor / Slim / Smarty / Thymeleaf / Tornado / Twig / Velocity /
自动指纹），工具 ID 形如 `web.ssti_smarty`。

当前项目移植时（`docs/superpowers/plans/2026-11-25-pentest-tools-batch3a.md` Task 4）
明确“移除 init/占位符注册”，因此：

- `sstiEngineTable`、`sstiEngineMeta`、`sstiPlaceholderTool` 仍在，但没有任何注册；
- `sstiPlaceholderTool.run` 是小写方法，未覆盖 `core.BaseTool.Run`，即使注册也会走到
  “工具未实现 Run”；
- `/api/tools`、`/api/health`、MCP `tools/list` 中只有 `web.ssti_jinja2`。

## 目标 / 非目标

目标：

- 把 19 个 SSTI 占位符接入当前项目的 registry，工具 ID、描述、默认模式与 CTF-NET 对齐。
- 占位符可被 REST / MCP 调用，返回原有的“[占位符] … 功能开发中”说明与实现要点。
- 前端目录把 19 个占位符（`web.ssti_jinja2` 除外）显式标记为“规划中”，不作为
  “已接入”卡片、不提供点击执行入口；REST / MCP 仍可调用并返回占位说明。

非目标：

- 不实现这 19 个引擎的真实利用逻辑（保持占位符）。
- 不改 `web.ssti_jinja2` 的真实实现。
- 不为占位符新增专用前端面板；目录中仅做“规划中”标记。

## 方案（选用）

1. 在 `ssti_base.go` 增加构造函数 `NewSSTIPlaceholderTools() []core.Tool`，
   按 `sstiEngineTable` 生成 `sstiPlaceholderTool`：
   - `NameAttr = "ssti_" + meta.Key`，`CategoryAttr = "web"`，`VersionAttr = "0.1.0"`；
   - `ParamsAttr = sstiParams(meta.DefaultMode)`；
   - `TimeoutAttr = 60s`。
2. `sstiPlaceholderTool.run` 改名为导出的 `Run`，使其真正实现 `core.Tool`。
3. `sstiParams` 改为 `sstiParams(defaultMode string)`，把 mode 参数的默认值设为引擎的
   `DefaultMode`（info / detect / exec）。`NewSSTIJinja2Tool` 改为 `sstiParams("exec")`。
   - 现有 `validateSsti` 的默认值逻辑保留，作为直接 Run 时的兜底。
4. `service.New` 注册完 11 个现有工具后，遍历 `pentest.NewSSTIPlaceholderTools()` 注册。
5. 测试：
   - 新增 `ssti_base_test.go`：19 个占位符、ID 唯一且不含 jinja2、各引擎默认模式、
     Validate 缺参报错、Run 的占位输出与未知模式报错；
   - `service_test.go`：tool_count 11 → 30，并断言 `web.ssti_angularjs` 等占位符出现；
   - `mcp_test.go`：补一个 `pentest_ssti_angularjs` 名称断言。
6. 文档：更新 `docs/pentest-tools.md` 的工具数量与“19 个 SSTI 引擎占位符”说明。

## 备选方案

- **恢复 CTF-NET 式 `init()` + 全局 registry**：当前项目是实例化 registry
  （`core.NewRegistry()` + `service.New` 显式注册），没有全局 registry；照搬会引入
  测试间共享状态，不符合现有架构。
- **只注册一个“SSTI 通用占位符”工具带引擎下拉**：与 CTF-NET 的 19 个独立工具 ID 不
  对齐，也无法按引擎给出默认模式和说明，不满足“同样的占位符”。

## 验收

- `go test -count=1 ./internal/pentesttools/...` 全绿。
- `/api/tools` 返回 30 个工具；health `tool_count=30`；MCP 列表含
  `pentest_ssti_angularjs` / `pentest_ssti_smarty` 等。
- 前端现有测试通过（工具列表与详情页兜底逻辑不改）。
