# 验证码绕过模块实施计划（内嵌 fuzzer）

**Goal:** 登录爆破的验证码绕过：六策略一键探测 + 有效策略爆破；OCR(外部命令)/手动看图兜底；验证码包(raw)+Cookie 传递。
**Architecture:** server 包扩展(captcha.go 探测/OCR/端点；fuzzer 引擎加 captcha 钩子与 hit 即停)→ fuzzer 页新增「验证码绕过」面板(store 扩展+组件)。
**Tech Stack:** Go(exec OCR/httptest)、React/zustand/vitest。
**Spec:** `docs/superpowers/specs/2026-12-01-captcha-bypass-design.md`

## Global Constraints

- 模板验证码位置用 `{{captcha}}`；`captcha` 为保留位置名，不得出现在 payloads（创建时 400）
- 探测判定关键词：验证码拒绝关键词命中 → enforced；密码错误关键词命中或两者皆无 → 见各策略证据；全部可配置
- OCR 失败重试 1 次；仍失败该结果 Error=「验证码识别失败」
- OCR 每失败组合不再重试超过 1 次；识别序列每 combo 独立(并发安全)
- 验证码包/探测目标过 repeaterCheckURL；结果预览沿用 64KiB
- 成功关键词命中 → 结果 hit=true；stop_on_hit → 命中即停止剩余组合
- 模板换行 \r\n 归一化(沿用 fuzzer normalize)
- Go 全绿(存量 flake 基线规则)；前端 vitest+tsc 绿；完成后 wails build

## Review Focus

1. **溢出/上限**：captcha 探测组合不进 fuzzer 组合引擎——无乘积风险；probe 请求数固定 ≤ 十几条
2. **Cookie 传递**：OCR 模式验证码包 Set-Cookie 必须进登录包 Cookie(同名覆盖)；测试断言目标收到的 Cookie
3. **并发识别序列**：多 worker 各自拉图识别，互不串值；测试注入 runner 断言按序
4. **OCR 失败路径**：runner 报错 → 重试 1 次 → 结果 Error 标注，请求仍发出(验证码值为空)或跳过?——设计取舍：仍发(值空)，错误字段标注
5. **命中即停竞态**：worker 内 Stop 与生产者竞速——复用既有 stopCh 语义，测试断言 stop 后不再派发

---

### Task 1: OCR 后端 + 验证码包拉图 + 端点

**Files:**
- Create: `server/captcha.go`
- Test: `server/captcha_test.go`

**Interfaces:**
- Produces:
  - `type OcrBackend string`；`OcrTesseract/OcrDdddocr`
  - `var ocrRunner func(backend OcrBackend, img []byte) (string, error)`（默认真实现；测试注入 fake）
  - `func DetectOcrBackends() map[OcrBackend]bool`（exec 探测；真实环境依赖，测试只断言 map 键存在）
  - `func mergeCookieHeader(existing string, setCookies []string) string`（Set-Cookie 取 name=value，同名覆盖 existing）
  - `func (s *Server) fetchCaptchaPackage(ctx, raw string) (img []byte, contentType string, cookies []string, err error)`（http.ReadRequest→checkURL→repeaterClient→Do→原始字节）
  - 路由进 `registerFuzzer`：`GET /api/fuzzer/ocr-backends`、`POST /api/fuzzer/captcha-fetch {captcha_raw}`、`POST /api/fuzzer/captcha-ocr {image_base64, backend}`

- [ ] **Step 1 失败测试**：mergeCookieHeader 表驱动(空 existing/同名覆盖/多条 Set-Cookie)；captcha-fetch 端点(httptest 图像服务回 PNG 字节+Set-Cookie → 响应 base64 与 cookies 正确)；captcha-ocr 注入 ocrRunner → 返回 fake 文本；ocr-backends 返回两键
- [ ] **Step 2** 确认失败
- [ ] **Step 3** 实现——tesseract 写临时文件 `tesseract <f> stdout --psm 7`；ddddocr 临时文件 + `python -c` 内联；fetch 用 repeaterClient(30s)
- [ ] **Step 4** `go test ./server/ -run 'TestMergeCookie|TestCaptchaFetch|TestCaptchaOcrEndpoint|TestOcrBackends' -count=1` + build 绿
- [ ] **Step 5** Commit `feat(fuzzer): OCR 后端/验证码包拉图与 Cookie 传递`

### Task 2: 六策略探测引擎 + 端点

**Files:**
- Create: `server/captcha_probe.go`
- Test: `server/captcha_probe_test.go`

**Interfaces:**
- Consumes: Task 1 的 sendWithClient 语义（探测用独立 client 亦可）
- Produces:
  - `type probeVerdict string`（bypassed/enforced/unknown）；`type probeResult struct{ Strategy, Verdict, Evidence string }`（json 小写）
  - `func classifyResponse(body string, captchaKw, pwdKw []string) probeVerdict`
  - `func (s *Server) runCaptchaProbe(ctx, req captchaProbeRequest) []probeResult`
  - `captchaProbeRequest{TemplateRaw string; CaptchaField string; CaptchaKw, PwdKw []string; Wildcards []string}`（模板密码填必错值——文档说明）
  - 策略: omit(整对删除 `captchaField={{captcha}}` 及多余 &)/empty/wildcard(zzzbypass)/fresh(同 omit,证据注明引擎无 cookie 天然新会话)/reuse(同值发两次看第二次)/backdoor(逐个万用值,任一 bypassed 即 bypassed)
  - `POST /api/fuzzer/captcha-probe` → `[{strategy,verdict,evidence}]`
  - 模板变体构造用占位符替换;omit 变体断言目标收到的 body 不含验证码对

- [ ] **Step 1 失败测试**：classifyResponse 表驱动(含/不含/都含)；httptest 目标按请求内容分类回包 → 六策略 verdict 断言；omit 断言目标实际收到的表单不含 captcha 对；reuse 断言两次同值
- [ ] **Step 2** 确认失败
- [ ] **Step 3** 实现——变体构造：omit 用 `strings.ReplaceAll("captchaField={{captcha}}&","")` 及 query 形态;各策略独立请求
- [ ] **Step 4** 测试绿 + build
- [ ] **Step 5** Commit `feat(fuzzer): 验证码六策略绕过探测`

### Task 3: 引擎 captcha 钩子 + hit 即停

**Files:**
- Modify: `server/fuzzer_session.go`、`server/fuzzer.go`(创建校验)、`server/captcha.go`(复用 fetch/ocr)
- Test: `server/fuzzer_session_test.go` 追加

**Interfaces:**
- Consumes: Task 1/2
- Produces:
  - `type fuzzCaptchaConfig struct{ Mode string; Value string; CaptchaRaw string; OcrBackend OcrBackend; HitKeywords []string; StopOnHit bool }`；`fuzzOpts.Captcha`
  - fuzzResult 增 `Hit bool `json:"hit,omitempty"``
  - `captcha` 保留位置：模板含 {{captcha}} 时从 positions 剔除；出现在 payloads → 创建 400；mode=none 且模板含 {{captcha}} → 400；ocr 模式 captchaRaw 空 → 400；所选 backend 不可用 → 400
  - executeFuzzCombo：combo 注入 captcha 值(none/empty/wildcard/fixed 常量;ocr=fetch+ocrRecognize 重试1次+Cookie 合并进模板 Cookie 头) → ApplyFuzzTemplate；响应 body 命中关键词 → Hit;StopOnHit → sess.Stop()

- [ ] **Step 1 失败测试**：fixed 模式目标回显 captcha=值 全组合一致；ocr 注入 runner 序列值按序到达目标(2 worker);OCR runner 失败 → 重试后成功用例 + 双失败用例(结果 Error 含「验证码识别失败」)；hit 标记 + stop_on_hit(10 combos 命中 v3 → 后续不派发)；保留位置 payloads=含 captcha → 创建 400
- [ ] **Step 2** 确认失败
- [ ] **Step 3** 实现——newFuzzSession 处理保留位置;executeFuzzCombo 前置 captcha 解析;hit 检查在结果 append 前
- [ ] **Step 4** fuzzer 全套测试 + 全包绿(flake 基线规则)
- [ ] **Step 5** Commit `feat(fuzzer): 验证码钩子(OCR/固定值/Cookie 传递)与命中即停`

### Task 4: 前端面板

**Files:**
- Create: `frontend/src/components/fuzzer/FuzzCaptchaPanel.tsx`、`frontend/src/components/fuzzer/__tests__/fuzzCaptchaPanel.test.tsx`
- Modify: `frontend/src/stores/useFuzzStore.ts`、`frontend/src/pages/FuzzerPage.tsx`、`frontend/src/stores/__tests__/useFuzzStore.test.ts`、`frontend/src/pages/__tests__/fuzzerPage.test.tsx`(渲染冒烟)

**Interfaces:**
- Produces:
  - store 增：`captchaMode/captchaValue/captchaRaw/ocrBackends/ocrBackend/hitKeywords/stopOnHit/probeResults/probing/captchaImage;` actions `setCaptchaMode 等/loadOcrBackends/probe()/fetchCaptchaImage()`；start() body 含 captcha 段；结果类型含 hit
  - Panel：折叠区「验证码绕过」——策略下拉(无/直发空值/万用值/固定复用/OCR)、参数(万用值/手动值/验证码包 textarea/后端下拉)、探测按钮+判定表(着色)、拉验证码按钮+img 展示、成功关键词+命中即停
  - 结果表 hit 行红色高亮

- [ ] **Step 1 失败测试**：store(探测 POST body 断言/结果写入;start body 含 captcha 段)；Panel(渲染策略/探测按钮;mock 探测返回 → 判定表着色行;拉验证码 → img src 为 dataURL)
- [ ] **Step 2** 确认失败
- [ ] **Step 3** 实现
- [ ] **Step 4** 面板+store 测试绿 + tsc
- [ ] **Step 5** Commit `feat(ui): 验证码绕过面板（策略/探测/OCR/命中即停）`

### Task 5: 全量门禁 + exe + 终审

- [ ] **Step 1** `go test ./server/ ./traffic/ -count=1`(基线规则) + `npx vitest run`(排除已裁定 flake) + `npx tsc --noEmit` + `go build ./...`
- [ ] **Step 2** `wails build`
- [ ] **Step 3** Commit(若有零星修复) + 终审派发 → 修复 → 最终汇报
