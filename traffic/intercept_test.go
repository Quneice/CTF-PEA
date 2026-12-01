package traffic

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	mproxy "github.com/lqqyt2423/go-mitmproxy/proxy"
)

// —— fake flow 构造 ——

func mustURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse url %q: %v", raw, err)
	}
	return u
}

func newReqFlow(t *testing.T, method, rawURL string, body []byte) *mproxy.Flow {
	t.Helper()
	u := mustURL(t, rawURL)
	h := http.Header{}
	h.Set("Host", u.Host)
	h.Set("Content-Type", "text/plain")
	if len(body) > 0 {
		h.Set("Content-Length", strconv.Itoa(len(body)))
	}
	return &mproxy.Flow{Request: &mproxy.Request{Method: method, URL: u, Proto: "HTTP/1.1", Header: h, Body: body}}
}

func newRespFlow(t *testing.T, status int, body []byte) *mproxy.Flow {
	t.Helper()
	f := newReqFlow(t, http.MethodGet, "http://example.com/", nil)
	f.Response = &mproxy.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"text/plain"}},
		Body:       body,
	}
	return f
}

// waitForPending 轮询直到挂起数量达到 want（addon 在独立 goroutine 中挂起）。
func waitForPending(t *testing.T, ic *HttpIntercept, want int) []PendingEntry {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		entries := ic.PendingSnapshot()
		if len(entries) >= want {
			return entries
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("pending 未达到 %d 条（当前 %d 条）", want, len(ic.PendingSnapshot()))
	return nil
}

func newTestIntercept(t *testing.T, timeout time.Duration) *HttpIntercept {
	t.Helper()
	ic := newIntercept(timeout, 200)
	ic.SetConfig(true, nil, 0) // ≤0 = 保留构造时的 timeout
	// SetConfig 的 seconds 覆盖会重置 timeout；这里只开开关，保留构造时给的 timeout。
	return ic
}

// —— 用例 ——

func TestRequestHoldAndForward(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newReqFlow(t, http.MethodGet, "http://example.com/api?x=1", nil)

	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()

	entries := waitForPending(t, ic, 1)
	if entries[0].Direction != DirectionRequest || entries[0].Method != http.MethodGet {
		t.Fatalf("pending 元数据不符: %+v", entries[0])
	}
	if !strings.Contains(string(entries[0].Raw), "GET /api?x=1 HTTP/1.1") {
		t.Fatalf("raw 报文缺请求行: %q", entries[0].Raw)
	}
	if err := ic.Decide(entries[0].ID, "forward", nil); err != nil {
		t.Fatalf("decide: %v", err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Request 未在 decide 后返回")
	}
	if f.Response != nil {
		t.Fatalf("forward 不应代答: %+v", f.Response)
	}
	if n := len(ic.PendingSnapshot()); n != 0 {
		t.Fatalf("decide 后 pending 应清空, got %d", n)
	}
}

func TestRequestForwardModifiedRecalculatesContentLength(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newReqFlow(t, http.MethodPost, "http://example.com/x", []byte("original-body"))

	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	entries := waitForPending(t, ic, 1)

	raw := "POST /x HTTP/1.1\r\nHost: example.com\r\nContent-Type: text/plain\r\n\r\nnew-longer-body"
	if err := ic.Decide(entries[0].ID, "forward_modified", []byte(raw)); err != nil {
		t.Fatalf("decide: %v", err)
	}
	<-done

	if string(f.Request.Body) != "new-longer-body" {
		t.Fatalf("body 未替换: %q", f.Request.Body)
	}
	if got := f.Request.Header.Get("Content-Length"); got != strconv.Itoa(len("new-longer-body")) {
		t.Fatalf("Content-Length 未重算: got %q", got)
	}
}

func TestRequestDropReplies403(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newReqFlow(t, http.MethodGet, "http://example.com/", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	entries := waitForPending(t, ic, 1)
	if err := ic.Decide(entries[0].ID, "drop", nil); err != nil {
		t.Fatalf("decide: %v", err)
	}
	<-done
	if f.Response == nil || f.Response.StatusCode != http.StatusForbidden {
		t.Fatalf("drop 应代答 403, got %+v", f.Response)
	}
}

func TestResponseDropReplaces504(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newRespFlow(t, http.StatusOK, []byte("secret"))
	done := make(chan struct{})
	go func() {
		ic.Response(f)
		close(done)
	}()
	entries := waitForPending(t, ic, 1)
	if entries[0].Direction != DirectionResponse || entries[0].StatusCode != http.StatusOK {
		t.Fatalf("pending 元数据不符: %+v", entries[0])
	}
	if err := ic.Decide(entries[0].ID, "drop", nil); err != nil {
		t.Fatalf("decide: %v", err)
	}
	<-done
	if f.Response.StatusCode != http.StatusGatewayTimeout || len(f.Response.Body) != 0 {
		t.Fatalf("响应 drop 应替换为 504 空体, got %d/%q", f.Response.StatusCode, f.Response.Body)
	}
}

func TestQueueFullDropsWith503(t *testing.T) {
	ic := newIntercept(60*time.Second, 200)
	ic.SetConfig(true, nil, 60)

	// 占满 200 条挂起。
	for i := 0; i < 200; i++ {
		f := newReqFlow(t, http.MethodGet, "http://example.com/full?id="+strconv.Itoa(i), nil)
		go ic.Request(f)
	}
	waitForPending(t, ic, 200)

	// 第 201 条：立即返回并代答 503。
	extra := newReqFlow(t, http.MethodGet, "http://example.com/overflow", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(extra)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("队列满时 Request 应立即返回（fail-closed）")
	}
	if extra.Response == nil || extra.Response.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("队列满应代答 503, got %+v", extra.Response)
	}
	if !strings.Contains(string(extra.Response.Body), "拦截队列已满") {
		t.Fatalf("503 体应提示队列已满: %q", extra.Response.Body)
	}

	// 清理：关闭拦截，放行全部挂起。
	ic.SetConfig(false, nil, 60)
	if n := len(ic.PendingSnapshot()); n != 0 {
		t.Fatalf("drain 后 pending 应为空, got %d", n)
	}
}

func TestQueueFullResponsePassesThrough(t *testing.T) {
	ic := newIntercept(60*time.Second, 200)
	ic.SetConfig(true, nil, 60)
	for i := 0; i < 200; i++ {
		f := newReqFlow(t, http.MethodGet, "http://example.com/full?id="+strconv.Itoa(i), nil)
		go ic.Request(f)
	}
	waitForPending(t, ic, 200)
	defer ic.SetConfig(false, nil, 60)

	resp := newRespFlow(t, http.StatusOK, []byte("ok"))
	done := make(chan struct{})
	go func() {
		ic.Response(resp)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("队列满时 Response 应直接放行")
	}
	if resp.Response == nil || resp.Response.StatusCode != http.StatusOK {
		t.Fatalf("队列满时响应不应被改动: %+v", resp.Response)
	}
	for _, e := range ic.PendingSnapshot() {
		if e.Direction == DirectionResponse {
			t.Fatalf("队列满时响应不应入队: %+v", e)
		}
	}
}

func TestTimeoutAutoForward(t *testing.T) {
	ic := newIntercept(50*time.Millisecond, 200)
	ic.SetConfig(true, nil, 0) // ≤0 = 保留 50ms 超时
	f := newReqFlow(t, http.MethodGet, "http://example.com/", nil)

	start := time.Now()
	ic.Request(f)
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("超时放行过慢: %v", elapsed)
	}
	if f.Response != nil {
		t.Fatalf("超时放行不应代答: %+v", f.Response)
	}
	if n := len(ic.PendingSnapshot()); n != 0 {
		t.Fatalf("超时后 pending 应清空, got %d", n)
	}
}

func TestSkipsConnectWebSocketSSE(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)

	connect := newReqFlow(t, http.MethodConnect, "https://example.com:443/", nil)
	ic.Request(connect)
	ws := newReqFlow(t, http.MethodGet, "http://example.com/ws", nil)
	ws.WebSocket = &mproxy.WebSocketData{}
	ic.Request(ws)
	sse := newRespFlow(t, http.StatusOK, nil)
	sse.SSE = &mproxy.SSEData{}
	ic.Response(sse)

	if n := len(ic.PendingSnapshot()); n != 0 {
		t.Fatalf("CONNECT/WebSocket/SSE 不应入队, got %d", n)
	}
	if connect.Response != nil || ws.Response != nil || sse.Response.StatusCode != http.StatusOK {
		t.Fatal("跳过的 flow 不应被改动")
	}
}

func TestDisableDrainsPending(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newReqFlow(t, http.MethodGet, "http://example.com/", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	waitForPending(t, ic, 1)

	ic.SetConfig(false, nil, 60)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("关闭拦截后挂起的 flow 应被放行")
	}
	if len(ic.PendingSnapshot()) != 0 {
		t.Fatal("drain 后 pending 应为空")
	}
	if ic.State().Enabled {
		t.Fatal("Enabled 应为 false")
	}
}

func TestDecideUnknownIDErrors(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	if err := ic.Decide("nonexistent", "forward", nil); err == nil {
		t.Fatal("未知 id 应返回错误")
	}
}

func TestStateDefaults(t *testing.T) {
	ic := newIntercept(60*time.Second, 200)
	s := ic.State()
	if s.Enabled || s.TimeoutSeconds != 60 || s.MaxPending != 200 || s.PendingCount != 0 {
		t.Fatalf("默认状态不符: %+v", s)
	}
}

func TestOpenWiresIntercept(t *testing.T) {
	dir := t.TempDir()
	tr, err := Open(dir, "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer tr.Close()

	ic := tr.Intercept()
	if ic == nil {
		t.Fatal("Open 后 Intercept() 不应为 nil")
	}
	s := ic.State()
	if s.Enabled || s.TimeoutSeconds != 60 || s.MaxPending != 200 || s.PendingCount != 0 {
		t.Fatalf("默认拦截状态不符: %+v", s)
	}
}

func TestRequestForwardModifiedPathEdit(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	f := newReqFlow(t, http.MethodGet, "http://example.com/original?q=1", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	entries := waitForPending(t, ic, 1)
	raw := "GET /edited?q=2 HTTP/1.1\r\nHost: example.com\r\n\r\n"
	if err := ic.Decide(entries[0].ID, "forward_modified", []byte(raw)); err != nil {
		t.Fatalf("decide: %v", err)
	}
	<-done
	if f.Request.URL.Path != "/edited" || f.Request.URL.RawQuery != "q=2" {
		t.Fatalf("请求行 path/query 编辑未生效: %v", f.Request.URL)
	}
	if f.Request.URL.Host != "example.com" {
		t.Fatalf("相对 URL 编辑不应改 host: %v", f.Request.URL)
	}
}

func TestTimeoutNotifiesSubscribers(t *testing.T) {
	ic := newTestIntercept(t, 20*time.Millisecond)
	ch, cancel := ic.Subscribe()
	defer cancel()
	f := newReqFlow(t, http.MethodGet, "http://example.com/timeout-notify", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("超时后 flow 未放行")
	}
	// 超时驱逐把挂起项移出队列,必须通知订阅者刷新(SSE 才能移除幽灵条目)。
	select {
	case <-ch:
	case <-time.After(3 * time.Second):
		t.Fatal("超时驱逐未通知订阅者")
	}
}

func TestDecideSentinelErrors(t *testing.T) {
	ic := newTestIntercept(t, 60*time.Second)
	if err := ic.Decide("ghost", "forward", nil); !errors.Is(err, ErrUnknownPending) {
		t.Fatalf("未知 id 应返回 ErrUnknownPending: %v", err)
	}
	if err := ic.Decide("ghost", "explode", nil); !errors.Is(err, ErrBadDecision) {
		t.Fatalf("坏动作应返回 ErrBadDecision: %v", err)
	}
	f := newReqFlow(t, http.MethodGet, "http://example.com/sentinel", nil)
	done := make(chan struct{})
	go func() {
		ic.Request(f)
		close(done)
	}()
	entries := waitForPending(t, ic, 1)
	if err := ic.Decide(entries[0].ID, "forward_modified", nil); !errors.Is(err, ErrBadDecision) {
		t.Fatalf("forward_modified 缺 raw 应返回 ErrBadDecision: %v", err)
	}
	if err := ic.Decide(entries[0].ID, "forward_modified", []byte("not a request line")); !errors.Is(err, ErrBadDecision) {
		t.Fatalf("raw 解析失败应返回 ErrBadDecision: %v", err)
	}
	if err := ic.Decide(entries[0].ID, "forward", nil); err != nil {
		t.Fatalf("清理 decide: %v", err)
	}
	<-done
}
