package server

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func fuzzCreateBody(t *testing.T, v any) *http.Request {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return httptest.NewRequest(http.MethodPost, "/api/fuzzer/attacks", strings.NewReader(string(b)))
}

// 等待会话完成的 REST 版:轮询 detail handler。
func waitFuzzDetailDone(t *testing.T, s *Server, id string) map[string]any {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		w := httptest.NewRecorder()
		s.getFuzzAttack(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/attacks/"+id+"?id="+id, nil))
		if w.Code == 200 {
			var out map[string]any
			_ = json.Unmarshal(w.Body.Bytes(), &out)
			if done, _ := out["done"].(bool); done {
				return out
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("5s 内攻击未完成")
	return nil
}

func TestCreateFuzzAttack(t *testing.T) {
	srv, _ := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")

	t.Run("合法创建返回 attack_id 与 total", func(t *testing.T) {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?p={{u}}&q={{p}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "cluster_bomb",
			"concurrency":  3,
			"payloads":     map[string]any{"u": []string{"a", "b"}, "p": []string{"1", "2", "3"}},
		}))
		if w.Code != 200 {
			t.Fatalf("应 200, got %d %s", w.Code, w.Body.String())
		}
		var out struct {
			AttackID string `json:"attack_id"`
			Total    int    `json:"total"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		if out.AttackID == "" || out.Total != 6 {
			t.Fatalf("响应不符: %s", w.Body.String())
		}
		waitFuzzDetailDone(t, s, out.AttackID)
	})
	t.Run("模板无占位符 400", func(t *testing.T) {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/ HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "sniper",
			"payloads":     map[string]any{},
		}))
		if w.Code != 400 {
			t.Fatalf("应 400, got %d", w.Code)
		}
	})
	t.Run("payloads 键与占位符不一致 400", func(t *testing.T) {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?p={{u}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "sniper",
			"payloads":     map[string]any{"other": []string{"x"}},
		}))
		if w.Code != 400 {
			t.Fatalf("应 400, got %d", w.Code)
		}
	})
	t.Run("组合总数超上限 400", func(t *testing.T) {
		// bomb: 1001 × 101 = 101101 > 100000
		a := make([]string, 1001)
		b := make([]string, 101)
		for i := range a {
			a[i] = "a" + string(rune('a'+i%26))
		}
		for i := range b {
			b[i] = "b" + string(rune('a'+i%26))
		}
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?p={{a}}&q={{b}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "cluster_bomb",
			"payloads":     map[string]any{"a": a, "b": b},
		}))
		if w.Code != 400 {
			t.Fatalf("应 400, got %d", w.Code)
		}
	})
	t.Run("payload 超 64KiB 400", func(t *testing.T) {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?p={{u}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "sniper",
			"payloads":     map[string]any{"u": []string{strings.Repeat("x", 65<<10)}},
		}))
		if w.Code != 400 {
			t.Fatalf("应 400, got %d", w.Code)
		}
	})
	t.Run("未知模式 400", func(t *testing.T) {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?p={{u}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "nuke",
			"payloads":     map[string]any{"u": []string{"x"}},
		}))
		if w.Code != 400 {
			t.Fatalf("应 400, got %d", w.Code)
		}
	})
}

func TestFuzzDetailAndStop(t *testing.T) {
	srv, _ := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	w := httptest.NewRecorder()
	s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
		"template_raw": "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n",
		"mode":         "sniper",
		"payloads":     map[string]any{"i": []string{"1", "2", "3", "4", "5", "6"}},
	}))
	var created struct {
		AttackID string `json:"attack_id"`
		Total    int    `json:"total"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &created)
	if created.Total != 6 {
		t.Fatalf("total 应 6: %s", w.Body.String())
	}

	out := waitFuzzDetailDone(t, s, created.AttackID)
	results, _ := out["results"].([]any)
	if len(results) != 6 {
		t.Fatalf("结果应 6 条: %v", out["result_count"])
	}

	// 未知 id:404
	w = httptest.NewRecorder()
	s.stopFuzzAttack(w, httptest.NewRequest(http.MethodPost, "/api/fuzzer/attacks/ghost/stop?id=ghost", nil))
	if w.Code != 404 {
		t.Fatalf("未知 id stop 应 404, got %d", w.Code)
	}
	w = httptest.NewRecorder()
	s.getFuzzAttack(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/attacks/ghost?id=ghost", nil))
	if w.Code != 404 {
		t.Fatalf("未知 id detail 应 404, got %d", w.Code)
	}

	// 列表包含该会话
	w = httptest.NewRecorder()
	s.listFuzzAttacks(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/attacks", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), created.AttackID) {
		t.Fatalf("列表应含会话: %d %s", w.Code, w.Body.String())
	}
}

func TestFuzzStream(t *testing.T) {
	srv, _ := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	w := httptest.NewRecorder()
	s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
		"template_raw": "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n",
		"mode":         "sniper",
		"payloads":     map[string]any{"i": []string{"1", "2", "3", "4", "5", "6"}},
	}))
	var created struct {
		AttackID string `json:"attack_id"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &created)

	// 真实 HTTP server + 分帧读取(recorder 并发轮询有数据竞态)。
	sseSrv := httptest.NewServer(http.HandlerFunc(s.streamFuzzAttack))
	defer sseSrv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sseSrv.URL+"?id="+created.AttackID, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := sseSrv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	frames := make(chan string, 64)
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
		deadline := time.After(5 * time.Second)
		for {
			select {
			case f := <-frames:
				if strings.Contains(f, want) {
					return
				}
			case <-deadline:
				t.Fatalf("5s 内未收到含 %q 的帧", want)
			}
		}
	}
	waitFrame("event: snapshot")
	waitFrame("event: done")
	cancel()
	select {
	case <-readDone:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel 后 SSE 未退出")
	}
}

func TestFuzzSessionLRU(t *testing.T) {
	srv, _ := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	create := func() string {
		w := httptest.NewRecorder()
		s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
			"template_raw": "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n",
			"mode":         "sniper",
			"payloads":     map[string]any{"i": []string{"1"}},
		}))
		var out struct {
			AttackID string `json:"attack_id"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		waitFuzzDetailDone(t, s, out.AttackID)
		return out.AttackID
	}
	first := create()
	for i := 0; i < fuzzMaxSessions-1; i++ {
		create()
	}
	w := httptest.NewRecorder()
	s.listFuzzAttacks(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/attacks", nil))
	if !strings.Contains(w.Body.String(), first) {
		t.Fatalf("20 个会话时最早的应仍在: %s", w.Body.String())
	}
	extra := create()
	if extra == "" {
		t.Fatal("第 21 个应创建成功")
	}
	w = httptest.NewRecorder()
	s.listFuzzAttacks(w, httptest.NewRequest(http.MethodGet, "/api/fuzzer/attacks", nil))
	var listed []struct {
		AttackID string `json:"attack_id"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &listed)
	if len(listed) != fuzzMaxSessions {
		t.Fatalf("驱逐后应剩 %d, got %d", fuzzMaxSessions, len(listed))
	}
	for _, it := range listed {
		if it.AttackID == first {
			t.Fatal("最老的会话应被驱逐")
		}
	}
}

func TestFuzzStreamDoneOnConnect(t *testing.T) {
	srv, _ := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	w := httptest.NewRecorder()
	s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
		"template_raw": "GET http://" + host + "/?i={{i}} HTTP/1.1\r\nHost: h\r\n\r\n",
		"mode":         "sniper",
		"payloads":     map[string]any{"i": []string{"1"}},
	}))
	var created struct {
		AttackID string `json:"attack_id"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &created)
	waitFuzzDetailDone(t, s, created.AttackID)

	// 会话已结束时连接:必须仍能收到 done(此前只靠 notify,已完成会话连接后永远等不到)。
	sseSrv := httptest.NewServer(http.HandlerFunc(s.streamFuzzAttack))
	defer sseSrv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sseSrv.URL+"?id="+created.AttackID, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := sseSrv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	frames := make(chan string, 64)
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
				continue
			}
			buf.WriteString(line)
			buf.WriteString("\n")
		}
	}()
	seenSnapshot, seenDone := false, false
	deadline := time.After(5 * time.Second)
	for !(seenSnapshot && seenDone) {
		select {
		case f := <-frames:
			if strings.Contains(f, "event: snapshot") {
				seenSnapshot = true
			}
			if strings.Contains(f, "event: done") {
				seenDone = true
			}
		case <-deadline:
			t.Fatalf("5s 内 snapshot=%v done=%v", seenSnapshot, seenDone)
		}
	}
	cancel()
	select {
	case <-readDone:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel 后 SSE 未退出")
	}
}

// 终审 Critical:创建端点必须把 captcha 视为保留位置(此前 len(payloads)!=len(positions)
// 与保留名拒绝构成无解契约,UI 永远 400)。
func TestCreateFuzzAttackCaptchaReserved(t *testing.T) {
	srv, hits := newFuzzTarget(t, 0)
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	w := httptest.NewRecorder()
	s.createFuzzAttack(w, fuzzCreateBody(t, map[string]any{
		"template_raw": "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha={{captcha}}",
		"mode":         "sniper",
		"concurrency":  1,
		"payloads":     map[string]any{"pwd": []string{"a", "b"}}, // 无 captcha:前端 resolvePayloads 的形态
		"captcha": map[string]any{
			"mode":         "fixed",
			"value":        "0531",
			"hit_keywords": []string{"flag{"},
		},
	}))
	if w.Code != 200 {
		t.Fatalf("captcha 模板创建应 200, got %d %s", w.Code, w.Body.String())
	}
	var out struct {
		AttackID string `json:"attack_id"`
		Total    int    `json:"total"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out.Total != 2 {
		t.Fatalf("total 应为 2(不含 captcha), got %d", out.Total)
	}
	waitFuzzDetailDone(t, s, out.AttackID)
	if hits.Load() != 2 {
		t.Fatalf("目标应收到 2 次, got %d", hits.Load())
	}
}

// 终审 Important:带空白的 {{ captcha }} 应同样被替换(此前只按字面 {{captcha}})。
func TestFuzzCaptchaWhitespacePlaceholder(t *testing.T) {
	srv, bodies := newEchoLoginTarget(t, "")
	t.Setenv(repeaterAllowLocalEnv, "1")
	s := &Server{m: &Manager{}}
	host := strings.TrimPrefix(srv.URL, "http://")
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw: "POST http://" + host + "/login HTTP/1.1\r\nHost: h\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nuser=admin&pwd={{pwd}}&captcha={{ captcha }}",
		mode:        FuzzSniper,
		sets:        map[string][]string{"pwd": {"v1"}},
		concurrency: 1,
		captcha: fuzzCaptchaConfig{Mode: "fixed", Value: "0531"},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.runFuzz(sess)
	waitForFuzzDone(t, sess)
	for _, b := range *bodies {
		if !strings.Contains(b, "captcha=0531") || strings.Contains(b, "{{") {
			t.Fatalf("空白占位符应被替换: %s", b)
		}
	}
}
