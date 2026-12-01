package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestClassifyResponse(t *testing.T) {
	cases := []struct {
		name string
		body string
		want probeVerdict
	}{
		{"验证码拒绝", "验证码错误,请重新输入", probeEnforced},
		{"密码错误视为绕过", "用户名或密码错误", probeBypassed},
		{"无关键词 unknown", "hello world", probeUnknown},
		{"两类都含优先 enforced", "验证码错误且密码错误", probeEnforced},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyResponse(tc.body, []string{"验证码错误"}, []string{"密码错误"})
			if got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
		})
	}
}

// newProbeTarget 行为可控的登录端点:
// mode=enforced → 只要有 captcha= 值就校验(缺/错 → 验证码错误);
// mode=ignored → 完全忽略验证码,按密码分类。
// 记录所有收到的 body 供断言。
func newProbeTarget(t *testing.T, mode string) (*httptest.Server, *[]string) {
	t.Helper()
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		body := r.Form.Encode()
		bodies = append(bodies, body)
		captcha := r.FormValue("captcha")
		if mode == "enforced" {
			if captcha == "" || captcha != "rightcode" {
				_, _ = w.Write([]byte("验证码错误,请重新输入"))
				return
			}
			_, _ = w.Write([]byte("用户名或密码错误"))
			return
		}
		// ignored:验证码随便,密码错就是密码错
		_, _ = w.Write([]byte("用户名或密码错误"))
	}))
	t.Cleanup(srv.Close)
	return srv, &bodies
}

func probeTemplate(host string) string {
	return "POST http://" + host + "/login HTTP/1.1\r\nHost: " + host +
		"\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 46\r\n\r\nuser=admin&password=wrongpw&captcha={{captcha}}"
}

func TestRunCaptchaProbeEnforced(t *testing.T) {
	srv, _ := newProbeTarget(t, "enforced")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	req := captchaProbeRequest{
		TemplateRaw:  probeTemplate(strings.TrimPrefix(srv.URL, "http://")),
		CaptchaField: "captcha",
		CaptchaKw:    []string{"验证码错误"},
		PwdKw:        []string{"密码错误"},
		Wildcards:    []string{"0000", "1234"},
	}
	results := s.runCaptchaProbe(req)
	if len(results) != 6 {
		t.Fatalf("应 6 条策略, got %d", len(results))
	}
	for _, r := range results {
		if r.Verdict != probeEnforced {
			t.Fatalf("强校验目标下 %s 应 enforced: %+v", r.Strategy, r)
		}
	}
}

func TestRunCaptchaProbeBypassed(t *testing.T) {
	srv, bodies := newProbeTarget(t, "ignored")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	req := captchaProbeRequest{
		TemplateRaw:  probeTemplate(strings.TrimPrefix(srv.URL, "http://")),
		CaptchaField: "captcha",
		CaptchaKw:    []string{"验证码错误"},
		PwdKw:        []string{"密码错误"},
		Wildcards:    []string{"0000", "1234"},
	}
	results := s.runCaptchaProbe(req)
	for _, r := range results {
		if r.Verdict != probeBypassed {
			t.Fatalf("忽略验证码目标下 %s 应 bypassed: %+v", r.Strategy, r)
		}
	}
	// omit 策略:目标收到的表单不含 captcha 对
	found := false
	for _, b := range *bodies {
		if !strings.Contains(b, "captcha=") {
			found = true
		}
	}
	if !found {
		t.Fatalf("omit 策略应发出不含 captcha= 的请求: %v", *bodies)
	}
	// reuse 策略:两次同值
	reuse := 0
	for _, b := range *bodies {
		if strings.Contains(b, "captcha=probe0000") {
			reuse++
		}
	}
	if reuse < 2 {
		t.Fatalf("reuse 策略应同值发两次, got %d", reuse)
	}
}

func TestCaptchaProbeEndpoint(t *testing.T) {
	srv, _ := newProbeTarget(t, "ignored")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	w := httptest.NewRecorder()
	s.captchaProbeEndpoint(w, httptest.NewRequest(http.MethodPost, "/api/fuzzer/captcha-probe",
		strings.NewReader(`{"template_raw":`+jsonQuote(probeTemplate(strings.TrimPrefix(srv.URL, "http://")))+
			`,"captcha_field":"captcha","captcha_kw":["验证码错误"],"pwd_kw":["密码错误"],"wildcards":["0000"]}`)))
	if w.Code != 200 {
		t.Fatalf("应 200, got %d %s", w.Code, w.Body.String())
	}
	var out []struct {
		Strategy string `json:"strategy"`
		Verdict  string `json:"verdict"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 6 {
		t.Fatalf("应 6 条, got %d", len(out))
	}
}
