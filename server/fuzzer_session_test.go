package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// 目标服务器:计数 + 延迟 + 回显 query。
func newFuzzTarget(t *testing.T, delay time.Duration) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if delay > 0 {
			time.Sleep(delay)
		}
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("resp:" + r.URL.RawQuery))
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

// waitForFuzzDone 轮询等待会话完成(测试辅助,生产走 SSE)。
func waitForFuzzDone(t *testing.T, sess *fuzzSession) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if sess.isDone() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("5s 内攻击未完成")
}

func TestFuzzEngineRunsAllCombos(t *testing.T) {
	t.Setenv(repeaterAllowLocalEnv, "1")
	srv, hits := newFuzzTarget(t, 0)
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	template := "GET http://" + host + "/?p={{u}}&q={{p}} HTTP/1.1\r\nHost: " + host + "\r\n\r\n"
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: template,
		mode:        FuzzClusterBomb,
		sets:        map[string][]string{"u": {"a", "b"}, "p": {"1", "2", "3"}},
		concurrency: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if sess.total != 6 {
		t.Fatalf("total 应为 6, got %d", sess.total)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	if hits.Load() != 6 {
		t.Fatalf("目标应收到 6 次请求, got %d", hits.Load())
	}
	results := sess.snapshotResults()
	if len(results) != 6 {
		t.Fatalf("结果应 6 条, got %d", len(results))
	}
	seen := map[string]bool{}
	for _, r := range results {
		if r.Status != 200 {
			t.Fatalf("status 应 200: %+v", r)
		}
		if r.Error != "" {
			t.Fatalf("不应有错误: %+v", r)
		}
		seen[r.Body] = true
	}
	if len(seen) != 6 {
		t.Fatalf("6 个组合应回显各不相同, got %d 种: %v", len(seen), seen)
	}
}

func TestFuzzSSRFBlocked(t *testing.T) {
	// 活的 loopback 目标(env 不放行):若 sendWithClient 的逐次防护被移除,
	// 该目标会真的收到请求——用 hits==0 保证防护不能被静默拿掉。
	srv, hits := newFuzzTarget(t, 0)
	s := &Server{m: &Manager{}}
	template := "GET http://{{h}}/metadata HTTP/1.1\r\nHost: h\r\n\r\n"
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: template,
		mode:        FuzzSniper,
		sets:        map[string][]string{"h": {"169.254.169.254", strings.TrimPrefix(srv.URL, "http://")}},
		concurrency: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	results := sess.snapshotResults()
	if len(results) != 2 {
		t.Fatalf("应 2 条结果, got %d", len(results))
	}
	for _, r := range results {
		if r.Error == "" {
			t.Fatalf("元数据/环回目标应被拒: %+v", r)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("被拒目标不应收到请求, got %d", hits.Load())
	}
}

func TestFuzzStopMidRun(t *testing.T) {
	t.Setenv(repeaterAllowLocalEnv, "1")
	srv, hits := newFuzzTarget(t, 200*time.Millisecond)
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	template := "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n"
	sets := map[string][]string{"i": {}}
	for i := 0; i < 50; i++ {
		sets["i"] = append(sets["i"], "v"+strconv.Itoa(i))
	}
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: template,
		mode:        FuzzSniper,
		sets:        sets,
		concurrency: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	time.Sleep(50 * time.Millisecond)
	sess.Stop()
	<-sess.doneCh
	if !sess.isDone() {
		t.Fatal("stop 后应 done")
	}
	if n := len(sess.snapshotResults()); n >= 50 {
		t.Fatalf("stop 后结果应不全: %d", n)
	}
	// 目标停止后不应继续收到请求(允许在途的少量完成)
	time.Sleep(600 * time.Millisecond)
	final := hits.Load()
	time.Sleep(400 * time.Millisecond)
	if hits.Load() != final {
		t.Fatalf("stop 后目标仍在收请求: %d → %d", final, hits.Load())
	}
}

func TestFuzzResultCapDrops(t *testing.T) {
	t.Setenv(repeaterAllowLocalEnv, "1")
	srv, _ := newFuzzTarget(t, 0)
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	template := "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n"
	sets := map[string][]string{"i": {}}
	for i := 0; i < fuzzMaxResults+10; i++ {
		sets["i"] = append(sets["i"], "v"+strconv.Itoa(i))
	}
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: template,
		mode:        FuzzSniper,
		sets:        sets,
		concurrency: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	results := sess.snapshotResults()
	if len(results) != fuzzMaxResults {
		t.Fatalf("结果应封顶 %d, got %d", fuzzMaxResults, len(results))
	}
	if sess.droppedLoad() == 0 {
		t.Fatal("应有丢弃计数")
	}
}

// ---- 验证码钩子(Task 3) ----

func newEchoLoginTarget(t *testing.T, captchaCookie string) (*httptest.Server, *[]string) {
	t.Helper()
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		line := r.Form.Encode() + "|cookie=" + r.Header.Get("Cookie")
		if captchaCookie != "" {
			w.Header().Set("Set-Cookie", captchaCookie)
		}
		bodies = append(bodies, line)
		if strings.Contains(r.FormValue("pwd"), "v3") {
			_, _ = w.Write([]byte(`{"success":true,"flag":"flag{abc}"}`))
			return
		}
		_, _ = w.Write([]byte("密码错误:" + r.FormValue("captcha")))
	}))
	t.Cleanup(srv.Close)
	return srv, &bodies
}

func TestFuzzCaptchaFixed(t *testing.T) {
	srv, bodies := newEchoLoginTarget(t, "")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"pwd": {"v1", "v3"}},
		concurrency: 1,
		captcha: fuzzCaptchaConfig{
			Mode: "fixed", Value: "0531",
			HitKeywords: []string{"flag{"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	if len(*bodies) != 2 {
		t.Fatalf("应 2 次请求, got %d", len(*bodies))
	}
	for _, b := range *bodies {
		if !strings.Contains(b, "captcha=0531") {
			t.Fatalf("每次都应带上固定验证码: %s", b)
		}
	}
	// 命中标记:v3 命中 flag{
	results := sess.snapshotResults()
	hit := false
	for _, r := range results {
		if strings.Contains(r.Combo["pwd"], "v3") && !r.Hit {
			t.Fatalf("v3 应标记 hit: %+v", r)
		}
		if r.Hit {
			hit = true
		}
	}
	if !hit {
		t.Fatal("应有 hit 结果")
	}
}

func TestFuzzCaptchaOCR(t *testing.T) {
	srv, bodies := newEchoLoginTarget(t, "PHPSESSID=sess42; Path=/")
	// 验证码图服务
	imgSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Set-Cookie", "PHPSESSID=sess42; Path=/")
		_, _ = w.Write([]byte("fakepng"))
	}))
	defer imgSrv.Close()
	t.Setenv(repeaterAllowLocalEnv, "1")

	prev := ocrRunner
	values := []string{"1111", "2222"}
	sent := 0
	ocrRunner = func(_ OcrBackend, _ []byte) (string, error) {
		if sent >= len(values) {
			return "err", nil
		}
		v := values[sent]
		sent++
		return v, nil
	}
	defer func() { ocrRunner = prev }()

	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"pwd": {"v1", "v2"}},
		concurrency: 2,
		captcha: fuzzCaptchaConfig{
			Mode:       "ocr",
			CaptchaRaw: "GET " + imgSrv.URL + "/cap.png HTTP/1.1\r\nHost: h\r\n\r\n",
			OcrBackend: OcrTesseract,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	if sent != 2 {
		t.Fatalf("每 combo 应识别一次, got %d", sent)
	}
	joined := strings.Join(*bodies, " ;; ")
	if !strings.Contains(joined, "captcha=1111") || !strings.Contains(joined, "captcha=2222") {
		t.Fatalf("两个识别值都应到达目标: %s", joined)
	}
	if !strings.Contains(joined, "cookie=PHPSESSID=sess42") {
		t.Fatalf("登录包应携带验证码包的 Cookie: %s", joined)
	}
}

func TestFuzzCaptchaOCRFailure(t *testing.T) {
	srv, _ := newEchoLoginTarget(t, "")
	t.Setenv(repeaterAllowLocalEnv, "1")
	prev := ocrRunner
	calls := 0
	ocrRunner = func(_ OcrBackend, _ []byte) (string, error) {
		calls++
		return "", fmt.Errorf("boom")
	}
	defer func() { ocrRunner = prev }()

	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"pwd": {"v1"}},
		concurrency: 1,
		captcha: fuzzCaptchaConfig{
			Mode:       "ocr",
			CaptchaRaw: "GET http://" + host + "/cap.png HTTP/1.1\r\nHost: h\r\n\r\n",
			OcrBackend: OcrTesseract,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	if calls != 2 {
		t.Fatalf("OCR 失败应重试 1 次(共 2 次调用), got %d", calls)
	}
	results := sess.snapshotResults()
	if len(results) != 1 || !strings.Contains(results[0].Error, "验证码识别失败") {
		t.Fatalf("结果应标注验证码识别失败: %+v", results)
	}
}

func TestFuzzHitStopOnHit(t *testing.T) {
	srv, _ := newEchoLoginTarget(t, "")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	sets := map[string][]string{"pwd": {}}
	for i := 0; i < 10; i++ {
		sets["pwd"] = append(sets["pwd"], "v"+strconv.Itoa(i))
	}
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha=x",
		mode:        FuzzSniper,
		sets:        sets,
		concurrency: 1,
		captcha: fuzzCaptchaConfig{
			Mode: "fixed", Value: "0531",
			HitKeywords: []string{"flag{"},
			StopOnHit:   true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	results := sess.snapshotResults()
	if len(results) >= 10 {
		t.Fatalf("命中即停:结果应少于 10, got %d", len(results))
	}
	hitFound := false
	for _, r := range results {
		if r.Hit {
			hitFound = true
		}
	}
	if !hitFound {
		t.Fatal("应存在 hit 结果")
	}
}

func TestFuzzCaptchaValidation(t *testing.T) {
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := "127.0.0.1:1"
	// captcha 保留位置进 payloads → error
	if _, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/l HTTP/1.1\r\n\r\nu={{u}}&c={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"u": {"a"}, "captcha": {"x"}},
	}); err == nil {
		t.Fatal("captcha 进 payloads 应报错")
	}
	// mode=none 但模板含 {{captcha}} → error
	if _, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/l HTTP/1.1\r\n\r\nu={{u}}&c={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"u": {"a"}},
	}); err == nil {
		t.Fatal("模板含 {{captcha}} 而 captcha.mode=none 应报错")
	}
	// ocr 缺 captchaRaw → error
	if _, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/l HTTP/1.1\r\n\r\nu={{u}}&c={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"u": {"a"}},
		captcha:     fuzzCaptchaConfig{Mode: "ocr", OcrBackend: OcrTesseract},
	}); err == nil {
		t.Fatal("ocr 缺验证码包应报错")
	}
	// 未知 backend → error
	if _, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/l HTTP/1.1\r\n\r\nu={{u}}&c={{captcha}}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"u": {"a"}},
		captcha:     fuzzCaptchaConfig{Mode: "ocr", CaptchaRaw: "GET http://" + host + "/c HTTP/1.1\r\n\r\n", OcrBackend: OcrBackend("vision")},
	}); err == nil {
		t.Fatal("未知 OCR 后端应报错")
	}
}
