package server

import (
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
