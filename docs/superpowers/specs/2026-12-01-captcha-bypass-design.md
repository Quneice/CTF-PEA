# 验证码绕过模块设计（内嵌 fuzzer）

日期: 2026-12-01 ｜ 状态: 待批准

## 意图

针对登录爆破场景中常见验证码逻辑缺陷，提供「一键探测哪些绕过可行 + 按有效策略爆破」的能力。典型场景（CTF 实例）：验证码只在失败后才启用、新会话首次尝试免校验、服务端不实际校验等——此时每个新会话白送一次免验证码尝试，4 位密码空间即可并发爆破。OCR 用于「验证码强制启用」时的识别。

已确认决策：内嵌 fuzzer 页（复用引擎/结果表）；OCR 用外部命令探测（tesseract / python ddddocr）+ 手动看图输值兜底；v1 六策略全套探测。

## 六种绕过策略（探测语义）

给定：登录模板（raw）、字段名（user/password/captcha）、正确账号、一个错误密码样本、
**验证码错误关键词**（如「验证码」）与**密码错误关键词**（如「密码」）作响应分类依据。
每策略发探测请求，按响应关键词判定：`bypassed`（表现为密码错误/其他，未见验证码拒绝）/ `enforced`（命中验证码拒绝特征）/ `unknown`（两者都不含，给响应片段让用户自行判断）。

1. **直发（omit）**：请求完全不含验证码字段 → 服务器根本不校验
2. **空值（empty）**：`captcha=`（空值）
3. **任意值（wildcard）**：`captcha=<任意串>`
4. **新会话（fresh）**：无 cookie 全新会话发送（引擎本身无状态；服务端「首次免校验」即中招）
5. **同值复用（reuse）**：同一验证码值连发两次，第二次不报验证码错误 → 复用有效
6. **万用值（backdoor）**：常见后门值逐一试（0000/1111/1234/8888/###### 等，可配置）

探测报告：策略/判定/证据（响应片段）。判定为 bypassed 的策略推荐用于爆破。

## OCR 与验证码包

- **验证码包（captcha_raw）**：用户指定的 raw 请求（如 `GET /captcha.php HTTP/1.1` + 头），不是简单图片 URL——可携带取对验证码所需的会话/Referer 等头。响应体即图片字节。
- **OCR 模式每次尝试的循环**（每 combo 独立执行，多 worker 并发时各自独立拉图）：
  1. 发送验证码包 → 响应体 = 图片字节；捕获响应 `Set-Cookie`
  2. OCR 识别 → 验证码文本（失败重试 1 次，仍失败该结果标注「验证码识别失败」）
  3. 捕获的 Cookie 合并进登录包 Cookie 头（模板已有 Cookie 同名覆盖），替换 `{{captcha}}` 与其他爆破占位符后发送
- **手动兜底**：服务端用验证码包拉图（base64 回前端 + 附捕获的 Cookie），人工看图输值 → fixed 模式以该 Cookie+值复用
- **后端探测**：exec `tesseract --version` / `python -c "import ddddocr"`；都不可用 → UI 提示安装命令，仅剩手动模式
- 拉图目标过 `repeaterCheckURL`

## fuzzer 引擎集成

- 模板新增占位符 `{{captcha}}`；创建攻击时新增 captcha 配置：
  `{mode: none|empty|wildcard|fixed|ocr, field_value(万用/手动值), captcha_raw(验证码包), ocr_backend, hit_keywords[], stop_on_hit}`
- 引擎每 combo 发送前解析验证码值：none/empty/wildcard/fixed → 常量；ocr → 发验证码包拉图识别（带重试）+ Cookie 传递
- 结果新增 `hit` 标记（body 命中任一关键词）；`stop_on_hit` 时命中即取消剩余组合
- 探测与验证码包目标均过 `repeaterCheckURL`

## 端点

- `GET  /api/fuzzer/ocr-backends` → `{tesseract:bool, ddddocr:bool}`
- `POST /api/fuzzer/captcha-fetch {captcha_raw}` → `{image_base64, content_type, cookies}`（服务端按验证码包拉图；手动模式用）
- `POST /api/fuzzer/captcha-ocr {image_base64, backend}` → `{text}`
- `POST /api/fuzzer/captcha-probe {template_raw, fields{user,password,captcha}, username, wrong_password, captcha_keywords[], password_keywords[], wildcard_values[]}` → 六策略报告
- fuzzer attacks 创建请求体扩展 captcha 段

## UI（fuzzer 页新增「验证码绕过」区）

- 策略下拉（无/直发/空值/万用值/新会话/固定复用/OCR 识别）+ 对应参数（万用值/手动值/**验证码包编辑器**/后端选择）
- 「探测绕过」按钮 → 六策略判定表（策略/判定着色/证据片段）
- 成功关键词 + 命中即停勾选；结果表命中行红色高亮
- 手动模式：「拉取验证码」按钮按验证码包取图显示 + 捕获的 Cookie 展示，人工输值

## 非目标（v1）

滑块/点选行为验证码、验证码训练模型、cookie 会话自动管理（模板自带 Cookie 头）、IP 伪装（XFF 类）、reCAPTCHA/hCaptcha 类前端 token。

## 反目标

- 拉图/探测目标必须过 `repeaterCheckURL`（元数据/环回防护不豁免——本机靶场通过 env 放行，同重放器）

## 测试约束

- 探测引擎表驱动：httptest 目标可控响应（分别返回验证码错误/密码错误/其他），断言六策略判定
- OCR：注入 command runner 接口测执行路径；后端探测在未装环境返回 false
- captcha 钩子：httptest 目标断言每次发送前值被正确解析（fixed 常量 / ocr 注入 runner 的序列值）
- hit 标记与命中即停用例
- 前端 vitest + tsc 绿；完成后 `wails build`
