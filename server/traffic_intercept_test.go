package server

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/traffic"
	mproxy "github.com/lqqyt2423/go-mitmproxy/proxy"
)

// 拦截端点只依赖 Manager.traffic，直接注入真实 traffic 实例（不依赖 PG）。
func newInterceptTestServer(t *testing.T) (*Server, *traffic.HttpIntercept) {
	t.Helper()
	tr, err := traffic.Open(t.TempDir(), "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tr.Close() })
	s := &Server{m: &Manager{traffic: tr}}
	return s, tr.Intercept()
}

func newInterceptFlow(t *testing.T, method, rawURL string, body []byte) *mproxy.Flow {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	h := http.Header{}
	h.Set("Host", u.Host)
	if len(body) > 0 {
		h.Set("Content-Length", itoa(len(body)))
	}
	return &mproxy.Flow{Request: &mproxy.Request{Method: method, URL: u, Proto: "HTTP/1.1", Header: h, Body: body}}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	digits := ""
	for n > 0 {
		digits = string(rune('0'+n%10)) + digits
		n /= 10
	}
	return digits
}

// waitForInterceptPending 轮询直到挂起非空，返回第一条。
func waitForInterceptPending(t *testing.T, ic *traffic.HttpIntercept) traffic.PendingEntry {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if e := ic.PendingSnapshot(); len(e) > 0 {
			return e[0]
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("挂起队列未出现条目")
	return traffic.PendingEntry{}
}

func TestGetPutInterceptState(t *testing.T) {
	s, _ := newInterceptTestServer(t)

	w := httptest.NewRecorder()
	s.httpInterceptState(w, httptest.NewRequest("GET", "/api/traffic/intercept", nil))
	if w.Code != 200 {
		t.Fatalf("GET state: %d %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"max_pending":200`) || !strings.Contains(w.Body.String(), `"timeout_seconds":60`) {
		t.Fatalf("默认状态不符: %s", w.Body.String())
	}

	w = httptest.NewRecorder()
	s.httpInterceptState(w, httptest.NewRequest("PUT", "/api/traffic/intercept",
		strings.NewReader(`{"enabled":true,"rules":[{"host":"example","path":"/api"}],"timeout_seconds":30}`)))
	if w.Code != 200 {
		t.Fatalf("PUT state: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	s.httpInterceptState(w, httptest.NewRequest("GET", "/api/traffic/intercept", nil))
	body := w.Body.String()
	if !strings.Contains(body, `"enabled":true`) || !strings.Contains(body, `"timeout_seconds":30`) || !strings.Contains(body, `"host":"example"`) {
		t.Fatalf("PUT 未生效: %s", body)
	}

	w = httptest.NewRecorder()
	s.httpInterceptState(w, httptest.NewRequest("PUT", "/api/traffic/intercept", strings.NewReader(`{bad json`)))
	if w.Code != 400 {
		t.Fatalf("坏 JSON 应 400, got %d", w.Code)
	}
}

func TestPendingListAndDecide(t *testing.T) {
	s, ic := newInterceptTestServer(t)
	ic.SetConfig(true, nil, 60)

	f := newInterceptFlow(t, http.MethodPost, "http://example.com/submit", []byte("orig"))
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	entry := waitForInterceptPending(t, ic)

	w := httptest.NewRecorder()
	s.httpInterceptPending(w, httptest.NewRequest("GET", "/api/traffic/intercept/pending", nil))
	if w.Code != 200 {
		t.Fatalf("GET pending: %d", w.Code)
	}
	body := w.Body.String()
	// raw 为 []byte → JSON base64（二进制体安全），这里只断言元数据；raw 内容由 traffic 包用例覆盖。
	if !strings.Contains(body, entry.ID) || !strings.Contains(body, `"direction":"request"`) || !strings.Contains(body, `"raw"`) {
		t.Fatalf("pending 列表缺元数据: %s", body)
	}

	raw := "POST /modified HTTP/1.1\r\nHost: example.com\r\nContent-Type: text/plain\r\n\r\nedited-body"
	w = httptest.NewRecorder()
	s.httpInterceptDecide(w, httptest.NewRequest("POST", "/api/traffic/intercept/pending/"+entry.ID+"/decide?id="+entry.ID,
		strings.NewReader(`{"action":"forward_modified","raw":`+jsonQuote(raw)+`}`)))
	if w.Code != 200 {
		t.Fatalf("decide: %d %s", w.Code, w.Body.String())
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("decide 后 flow 未放行")
	}
	if f.Request.URL.Path != "/modified" || string(f.Request.Body) != "edited-body" {
		t.Fatalf("修改未生效: path=%q body=%q", f.Request.URL.Path, f.Request.Body)
	}

	w = httptest.NewRecorder()
	s.httpInterceptDecide(w, httptest.NewRequest("POST", "/api/traffic/intercept/pending/unknown/decide?id=unknown",
		strings.NewReader(`{"action":"forward"}`)))
	if w.Code != 404 {
		t.Fatalf("未知 id 应 404, got %d", w.Code)
	}
}

func TestInterceptEndpointsWithoutTraffic503(t *testing.T) {
	s := &Server{m: &Manager{}}
	for _, tc := range []struct {
		name    string
		method  string
		handler func(w http.ResponseWriter, r *http.Request)
	}{
		{"state", "GET", s.httpInterceptState},
		{"pending", "GET", s.httpInterceptPending},
		{"decide", "POST", s.httpInterceptDecide},
	} {
		w := httptest.NewRecorder()
		tc.handler(w, httptest.NewRequest(tc.method, "/api/traffic/intercept", nil))
		if w.Code != 503 {
			t.Fatalf("%s: 无 traffic 应 503, got %d", tc.name, w.Code)
		}
	}
}

func TestPendingStreamSSE(t *testing.T) {
	s, ic := newInterceptTestServer(t)
	ic.SetConfig(true, nil, 60)

	// 真实 HTTP server + client:httptest.ResponseRecorder 的 Body 不是并发安全的,
	// handler 写帧与测试轮询同时触碰会构成数据竞态(-race 必挂)。
	srv := httptest.NewServer(http.HandlerFunc(s.httpInterceptPendingStream))
	defer srv.Close()

	reqCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, srv.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	// 读 goroutine:SSE 按空行分帧,完整帧推入 channel;连接关闭(EOF)后退出。
	frames := make(chan string, 16)
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		sc := bufio.NewScanner(resp.Body)
		var buf strings.Builder
		for sc.Scan() {
			line := sc.Text()
			if line == "" {
				if buf.Len() > 0 {
					frames <- buf.String()
					buf.Reset()
				}
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue // keepalive 注释行
			}
			buf.WriteString(line)
			buf.WriteString("\n")
		}
	}()

	waitFrame := func(want string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case f := <-frames:
				if strings.Contains(f, want) {
					return
				}
			case <-deadline:
				t.Fatalf("3s 内未收到含 %q 的帧", want)
			}
		}
	}

	waitFrame("event: pending") // 首帧:连接即发全量快照

	f := newInterceptFlow(t, http.MethodGet, "http://example.com/sse-probe", nil)
	go ic.Request(f)
	entry := waitForInterceptPending(t, ic)
	waitFrame(entry.ID) // 入队推送

	_ = ic.Decide(entry.ID, "forward", nil)
	cancel()
	select {
	case <-readDone:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel 后 SSE 连接未关闭（订阅泄漏）")
	}
}

func TestCADownloadAndInstall(t *testing.T) {
	s, _ := newInterceptTestServer(t)

	// 捕获未开启 → ProxyCACert 为空 → CA 端点 400。
	w := httptest.NewRecorder()
	s.trafficCADownload(w, httptest.NewRequest("GET", "/api/traffic/ca.pem", nil))
	if w.Code != 400 {
		t.Fatalf("无 CA 应 400, got %d", w.Code)
	}
	w = httptest.NewRecorder()
	s.trafficCAInstall(w, httptest.NewRequest("POST", "/api/traffic/ca/install", nil))
	if w.Code != 400 {
		t.Fatalf("无 CA 安装应 400, got %d", w.Code)
	}

	// 写一个假 CA 文件并开启捕获标记 → 下载 200。
	tr := s.m.Traffic()
	caPath := tr.CACertPath()
	if err := os.WriteFile(caPath, []byte("-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.m.mu.Lock()
	s.m.trafficOn = true
	s.m.mu.Unlock()

	w = httptest.NewRecorder()
	s.trafficCADownload(w, httptest.NewRequest("GET", "/api/traffic/ca.pem", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "FAKE") {
		t.Fatalf("CA 下载失败: %d %s", w.Code, w.Body.String())
	}
	if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "x509") {
		t.Fatalf("CA Content-Type 应为证书类型: %q", ct)
	}
}

func jsonQuote(s string) string {
	b, err := json.Marshal(s)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func TestDecideErrorMapping(t *testing.T) {
	s, ic := newInterceptTestServer(t)
	ic.SetConfig(true, nil, 60)

	// 坏动作 → 400(请求问题,不该被当成「条目消失」)
	w := httptest.NewRecorder()
	s.httpInterceptDecide(w, httptest.NewRequest("POST", "/api/traffic/intercept/pending/x/decide?id=x",
		strings.NewReader(`{"action":"explode"}`)))
	if w.Code != 400 {
		t.Fatalf("坏动作应 400, got %d %s", w.Code, w.Body.String())
	}
	// 未知 id → 404(条目已消失,客户端应刷新队列)
	w = httptest.NewRecorder()
	s.httpInterceptDecide(w, httptest.NewRequest("POST", "/api/traffic/intercept/pending/ghost/decide?id=ghost",
		strings.NewReader(`{"action":"forward"}`)))
	if w.Code != 404 {
		t.Fatalf("未知 id 应 404, got %d %s", w.Code, w.Body.String())
	}
}
