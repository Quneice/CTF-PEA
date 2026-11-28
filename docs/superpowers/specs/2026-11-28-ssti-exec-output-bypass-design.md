# SSTI exec 输出过滤绕过设计（2026-11-28）

## 背景

`web.ssti_jinja2` 的 exec 模式所有自动链都以 `.read()` 结尾，没有任何输出层编码。
当目标能执行命令、但回显包含 `flag{...}` 被输出 WAF 拦掉时：

- `sstiClassify` 把响应判为 `blocked`；
- `runExec` 的 `attempt()` 只按明文 marker 截取输出，取不到内容；
- 最终误判为“链不可用/失败”，尽管 `cat /flag` 实际执行成功。

`read_file` 模式已有 `|reverse|join` 变体和 `sstiDecodeFlag` 本地还原，exec 模式缺失。
另外，仅给模板末尾追加 `|reverse|join` 并不够：整段输出（含 marker）会被反转或十六进制化，
现有 `sstiExtractBetween(body, marker)` 无法截取，必须同时升级回显截取与解码。

## 目标 / 非目标

目标：

- exec 模式下，输入过滤已绕过的链（尤其“纯 attr 拆片”）遇到输出过滤时，自动切换
  `|reverse|join` 或十六进制输出编码，在本地还原并返回 `output`、`flag`、`encoding`。
- 正常场景（如 `id` 明文回显）不额外发请求。

非目标：

- 不改 read_file 现有阶梯（阶段 1 会因复用 runExec 自动受益）。
- 不新增 Python 2 专用编码变体；默认 Python 3（`bytes.hex()`）。
- 不改 detect / info 行为。

## 方案（选用）

1. **输出编码器**
   - `reverse`：后缀 `|reverse|join`；marker 同样被反转，本地反转还原。
   - `hex`：后缀 `|attr('encode')('utf-8')|attr('hex')()`；marker 取十六进制，本地
     hex 解码（解码器同时兼容 `\xHH` 形式）。
2. **回显自动识别**：`runExec` 的 `attempt()` 依次尝试
   `marker` → `reverse(marker)` → `hex(marker)` 截取；命中编码形式后本地解码并返回
   `encoding` 标签。
3. **输出过滤兜底 pass**：常规入口链、子类枚举、绕过变体全部失败后，追加一轮：
   按“纯 attr 拆片 → lipsum → cycler → url_for → joiner → builtins import”的顺序，
   对每条链依次套 `reverse`、`hex` 后缀，命中即返回。
   正常命令命中明文链时不会进入该 pass，不增加请求；失败场景最多多 12 个请求。
4. **结果字段**：exec 成功时补充 `flag`（对还原后的输出用 `sstiFlagRe` 提取）和
   `encoding`；报告输出“输出含敏感词被过滤，已用 reverse/hex 编码并在本地还原”。
5. **前端**：`SSTIPanel` 的编码徽标由仅识别 `reverse` 扩展为 reverse/hex 通用文案。
6. **文档**：更新 `docs/pentest-tools.md` 的 SSTI 自动链加固说明。

## 备选方案

- **直接把编码变体写进 `sstiExecBypasses` 表**：改动更小，但会把“输入绕过”和
  “输出绕过”混在同一张表，排序与后续扩展不清晰；且无法集中处理 marker 解码。
  选用独立兜底 pass，保持职责分离。

## 验收

- 新增 Go 测试：
  - 输出 WAF 拦截 `flag` 时，reverse 纯 attr 链成功并还原 flag；
  - 同样场景下 hex 链成功并还原 flag；
  - 明文截取、反转 marker、hex marker 的单元测试。
- 现有 `go test ./internal/pentesttools/tools/pentest/...` 全绿。
- 前端 `npm test` 相关用例通过。
