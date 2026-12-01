package server

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMergeCookieHeader(t *testing.T) {
	cases := []struct {
		name     string
		existing string
		set      []string
		want     string
	}{
		{"空 existing", "", []string{"PHPSESSID=abc123; Path=/"}, "PHPSESSID=abc123"},
		{"同名覆盖", "PHPSESSID=old; theme=dark", []string{"PHPSESSID=new; Path=/x"}, "theme=dark; PHPSESSID=new"},
		{"多条 Set-Cookie", "a=1", []string{"b=2; HttpOnly", "c=3"}, "a=1; b=2; c=3"},
		{"existing 空串与多条", "", []string{"k=v", "j=w"}, "k=v; j=w"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := mergeCookieHeader(tc.existing, tc.set); got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
		})
	}
}

func TestCaptchaFetchEndpoint(t *testing.T) {
	// 图像服务:回 PNG 字节 + Set-Cookie
	png := []byte{0x89, 'P', 'N', 'G', 1, 2, 3, 4}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.RawQuery, "t=") {
			t.Errorf("验证码包应原样携带 query")
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Set-Cookie", "PHPSESSID=sess42; Path=/")
		_, _ = w.Write(png)
	}))
	defer srv.Close()
	t.Setenv(repeaterAllowLocalEnv, "1")

	s := &Server{m: &Manager{}}
	captchaRaw := "GET " + srv.URL + "/captcha.php?t=123 HTTP/1.1\r\nHost: x\r\nUser-Agent: fuzz\r\n\r\n"
	w := httptest.NewRecorder()
	s.fetchCaptchaEndpoint(w, httptest.NewRequest(http.MethodPost, "/api/fuzzer/captcha-fetch",
		strings.NewReader(`{"captcha_raw":`+jsonQuote(string(captchaRaw))+`}`)))
	if w.Code != 200 {
		t.Fatalf("应 200, got %d %s", w.Code, w.Body.String())
	}
	var out struct {
		ImageBase64 string `json:"image_base64"`
		ContentType string `json:"content_type"`
		Cookies     string `json:"cookies"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	dec, err := base64.StdEncoding.DecodeString(out.ImageBase64)
	if err != nil || !bytes.Equal(dec, png) {
		t.Fatalf("图像字节不符: %v", err)
	}
	if out.ContentType != "image/png" {
		t.Fatalf("content_type: %q", out.ContentType)
	}
	if !strings.Contains(out.Cookies, "PHPSESSID=sess42") {
		t.Fatalf("cookies 应捕获 Set-Cookie: %q", out.Cookies)
	}
}

func TestCaptchaOcrEndpoint(t *testing.T) {
	prev := ocrRunner
	ocrRunner = func(_ OcrBackend, img []byte) (string, error) {
		return "8241", nil
	}
	defer func() { ocrRunner = prev }()

	s := &Server{m: &Manager{}}
	img := base64.StdEncoding.EncodeToString([]byte("fakepng"))
	w := httptest.NewRecorder()
	s.captchaOcrEndpoint(w, httptest.NewRequest(http.MethodPost, "/api/fuzzer/captcha-ocr",
		strings.NewReader(`{"image_base64":"`+img+`","backend":"tesseract"}`)))
	if w.Code != 200 {
		t.Fatalf("应 200, got %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Text string `json:"text"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out.Text != "8241" {
		t.Fatalf("识别结果不符: %q", out.Text)
	}
}

func TestOcrBackendsEndpoint(t *testing.T) {
	s := &Server{m: &Manager{}}
	w := httptest.NewRecorder()
	s.ocrBackendsEndpoint(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/ocr-backends", nil))
	if w.Code != 200 {
		t.Fatalf("应 200, got %d", w.Code)
	}
	var out map[string]bool
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"tesseract", "ddddocr"} {
		if _, ok := out[k]; !ok {
			t.Fatalf("缺键 %s: %v", k, out)
		}
	}
}
