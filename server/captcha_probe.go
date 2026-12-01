package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
)

// 六策略验证码绕过探测:对登录模板逐策略发变体请求,按响应关键词分类判定。
// 模板里验证码字段值必须写 {{captcha}}(与爆破一致);模板密码填必然错误的值,
// 使「密码错误」响应可区分「验证码错误」响应。

type probeVerdict string

const (
	probeBypassed probeVerdict = "bypassed"
	probeEnforced probeVerdict = "enforced"
	probeUnknown  probeVerdict = "unknown"
)

type probeResult struct {
	Strategy string       `json:"strategy"`
	Verdict  probeVerdict `json:"verdict"`
	Evidence string       `json:"evidence"`
}

type captchaProbeRequest struct {
	TemplateRaw  string   `json:"template_raw"`
	CaptchaField string   `json:"captcha_field"`
	CaptchaKw    []string `json:"captcha_kw"`
	PwdKw        []string `json:"pwd_kw"`
	Wildcards    []string `json:"wildcards"`
}

// classifyResponse 按关键词分类响应:验证码拒绝 → enforced;密码错误 → bypassed;
// 两类都无 → unknown(两类都含时 enforced 优先,保守)。
func classifyResponse(body string, captchaKw, pwdKw []string) probeVerdict {
	for _, kw := range captchaKw {
		if kw != "" && strings.Contains(body, kw) {
			return probeEnforced
		}
	}
	for _, kw := range pwdKw {
		if kw != "" && strings.Contains(body, kw) {
			return probeBypassed
		}
	}
	return probeUnknown
}

// probeVariant 构造单次探测请求的模板变体(替换后重算 CL)。
func probeVariant(tmpl, captchaField string, mode string, value string) string {
	switch mode {
	case "omit", "fresh":
		// 整对删除:name={{captcha}} 及其悬挂的 & / ?mark
		out := strings.ReplaceAll(tmpl, captchaField+"={{captcha}}&", "")
		out = strings.ReplaceAll(out, "&"+captchaField+"={{captcha}}", "")
		out = strings.ReplaceAll(out, captchaField+"={{captcha}}", "")
		return recomputeFuzzCL(out)
	default:
		return ApplyFuzzTemplate(tmpl, map[string]string{captchaField: value})
	}
}

func (s *Server) sendProbe(ctx context.Context, client *http.Client, raw string) string {
	in, err := structuredFromRaw(raw)
	if err != nil {
		return "请求失败: " + err.Error()
	}
	in.UseRecordingProxy = boolPtr(false)
	resp := s.sendWithClient(ctx, client, in)
	if resp.Error != "" {
		return "请求失败: " + resp.Error
	}
	return resp.Body
}

// runCaptchaProbe 六策略探测(顺序:omit/empty/wildcard/fresh/reuse/backdoor)。
func (s *Server) runCaptchaProbe(req captchaProbeRequest) []probeResult {
	ctx := context.Background()
	template := normalizeFuzzTemplate(req.TemplateRaw)
	field := req.CaptchaField
	if field == "" {
		field = "captcha"
	}
	if len(req.Wildcards) == 0 {
		req.Wildcards = []string{"0000", "1234", "8888"}
	}
	client := s.repeaterClient(clampRepeaterTimeout(fuzzDefaultTimeout),
		repeaterSendRequest{UseRecordingProxy: boolPtr(false)}, &url.URL{})
	defer client.CloseIdleConnections()

	verdict := func(raw string) (probeVerdict, string) {
		body := s.sendProbe(ctx, client, raw)
		return classifyResponse(body, req.CaptchaKw, req.PwdKw), body
	}
	short := func(v probeVerdict, body string) probeResult {
		ev := body
		if len(ev) > 120 {
			ev = ev[:120] + "…"
		}
		return probeResult{Verdict: v, Evidence: ev}
	}

	results := make([]probeResult, 0, 6)

	// 1. omit:整对删除
	{
		v, body := verdict(probeVariant(template, field, "omit", ""))
		r := short(v, body)
		r.Strategy = "omit"
		if v == probeBypassed {
			r.Evidence = "服务器未校验验证码字段(直接进入密码校验)"
		}
		results = append(results, r)
	}
	// 2. empty
	{
		v, body := verdict(probeVariant(template, field, "value", ""))
		r := short(v, body)
		r.Strategy = "empty"
		results = append(results, r)
	}
	// 3. wildcard(任意值)
	{
		v, body := verdict(probeVariant(template, field, "value", "zzzbypass"))
		r := short(v, body)
		r.Strategy = "wildcard"
		results = append(results, r)
	}
	// 4. fresh:引擎每请求无 cookie,天然新会话——同 omit 语义,证据说明映射
	{
		v, body := verdict(probeVariant(template, field, "fresh", ""))
		r := short(v, body)
		r.Strategy = "fresh"
		if v == probeBypassed {
			r.Evidence = "新会话免验证码校验(引擎每请求独立无 cookie,爆破天然利用此缺陷)"
		}
		results = append(results, r)
	}
	// 5. reuse:同值连发两次,按第二次判定
	{
		fixed := "probe0000"
		_, _ = verdict(probeVariant(template, field, "value", fixed))
		v, body := verdict(probeVariant(template, field, "value", fixed))
		r := short(v, body)
		r.Strategy = "reuse"
		if v == probeBypassed {
			r.Evidence = "验证码同值复用有效(第二次仍未校验)"
		}
		results = append(results, r)
	}
	// 6. backdoor:常见万用值,任一绕过即 bypassed
	{
		verdicts := []probeVerdict{}
		worked := ""
		for _, val := range req.Wildcards {
			v, _ := verdict(probeVariant(template, field, "value", val))
			verdicts = append(verdicts, v)
			if v == probeBypassed && worked == "" {
				worked = val
			}
		}
		r := probeResult{Strategy: "backdoor"}
		for _, v := range verdicts {
			if v == probeBypassed {
				r.Verdict = probeBypassed
				r.Evidence = "万用值 " + worked + " 通过验证码校验"
				break
			}
		}
		if r.Verdict == "" {
			r.Verdict = probeEnforced
			for _, v := range verdicts {
				if v == probeUnknown {
					r.Verdict = probeUnknown
					break
				}
			}
			if r.Verdict == probeEnforced {
				r.Evidence = "全部万用值被验证码校验拒绝"
			}
		}
		results = append(results, r)
	}
	return results
}

// captchaProbeEndpoint POST /api/fuzzer/captcha-probe。
func (s *Server) captchaProbeEndpoint(w http.ResponseWriter, r *http.Request) {
	var in captchaProbeRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, fuzzCreateMaxSum))
	if err := dec.Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效")
		return
	}
	if strings.TrimSpace(in.TemplateRaw) == "" {
		writeErr(w, http.StatusBadRequest, "template_raw 必填")
		return
	}
	if !strings.Contains(normalizeFuzzTemplate(in.TemplateRaw), "{{captcha}}") {
		writeErr(w, http.StatusBadRequest, "模板需包含 {{captcha}} 占位符")
		return
	}
	results := s.runCaptchaProbe(in)
	writeJSON(w, http.StatusOK, results)
}
