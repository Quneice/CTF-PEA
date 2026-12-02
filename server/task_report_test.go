package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/intercept"
)

// newTaskReportEnv 用隔离的临时 SQLite 库构造最小可用的 Manager + Server，
// 不触碰共享数据库，也不启动引擎/调度器。
func newTaskReportEnv(t *testing.T) (*Manager, *Server, *db.DB) {
	t.Helper()
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "task-report.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := db.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	m := &Manager{pg: d, dir: t.TempDir(), assets: d.Assets(), tasks: map[string]*Task{}, interceptor: intercept.New(d)}
	s := &Server{ctx: context.Background(), m: m, jwtKey: []byte("task-report-test-signing-key")}
	return m, s, d
}

// reportFakeProvider 记录最近一次请求的假 LLM，用于验证摘要事实注入与回退。
type reportFakeProvider struct {
	text    string
	fail    error
	lastReq llm.CompletionRequest
}

func (p *reportFakeProvider) Complete(_ context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	if p.fail != nil {
		return llm.Message{}, "", llm.Usage{}, p.fail
	}
	p.lastReq = req
	return llm.Message{Role: llm.RoleAssistant, Content: []llm.ContentBlock{llm.TextBlock(p.text)}}, "end_turn", llm.Usage{}, nil
}

func (p *reportFakeProvider) Stream(context.Context, llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		yield(llm.StreamEvent{}, errors.New("test expects non-streaming"))
	}
}

func (s *Server) installFakeLLM(p llm.Provider) {
	s.cfgMu.Lock()
	defer s.cfgMu.Unlock()
	s.llmOn = true
	s.llmProv = p
	s.llmCfg = agent.Config{}
}

func TestSetTaskStatusGuardedFiresTerminalHook(t *testing.T) {
	m, _, d := newTaskReportEnv(t)
	fired := make(chan string, 4)
	m.OnTaskTerminal = func(taskID int64, status string) {
		fired <- fmt.Sprintf("%d:%s", taskID, status)
	}
	task, err := d.CreateTaskWithOptions("", "goal", db.TaskCreateOptions{Schedule: nil})
	if err != nil {
		t.Fatal(err)
	}
	id := strconv.FormatInt(task.ID, 10)

	won, err := m.SetTaskStatusGuarded(id, "done")
	if err != nil || !won {
		t.Fatalf("first terminal write: won=%v err=%v", won, err)
	}
	select {
	case got := <-fired:
		if got != fmt.Sprintf("%d:done", task.ID) {
			t.Fatalf("hook args = %q", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("OnTaskTerminal not fired after terminal write")
	}

	// 已终态：再次写入 won=false，不得重复触发。
	won2, _ := m.SetTaskStatusGuarded(id, "timeout")
	if won2 {
		t.Fatal("second terminal write should not win")
	}
	select {
	case got := <-fired:
		t.Fatalf("hook fired twice: %s", got)
	case <-time.After(300 * time.Millisecond):
	}
}

func TestGenerateTaskReportTemplateFallback(t *testing.T) {
	_, s, d := newTaskReportEnv(t)
	task, err := d.CreateTaskWithOptions("", "拿到 flag", db.TaskCreateOptions{Name: "幸福小区"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "SQL 注入", "UNION 注入", db.SeverityCritical, "UNION 确认 6 列", "6 columns", "worker-1", nil); err != nil {
		t.Fatal(err)
	}
	if err := s.generateTaskReport(task.ID); err != nil {
		t.Fatal(err)
	}
	rep, err := d.GetTaskReport(task.ID)
	if err != nil || rep == nil {
		t.Fatalf("GetTaskReport = (%+v, %v)", rep, err)
	}
	if rep.Status != "done" || rep.Generator != "template" {
		t.Fatalf("row = %+v", rep)
	}
	for _, want := range []string{
		"# 渗透测试报告：幸福小区",
		"### 1. [严重] UNION 注入",
		"本次测试完成，共发现 1 项",
	} {
		if !strings.Contains(rep.Content, want) {
			t.Errorf("report missing %q:\n%s", want, rep.Content)
		}
	}
}

func TestGenerateTaskReportLLMSummary(t *testing.T) {
	_, s, d := newTaskReportEnv(t)
	task, err := d.CreateTaskWithOptions("", "goal", db.TaskCreateOptions{Name: "LLM 摘要任务"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "弱口令", "后台弱口令", db.SeverityHigh, "admin/admin", "登录成功", "worker-1", nil); err != nil {
		t.Fatal(err)
	}
	fake := &reportFakeProvider{text: "本次测试确认高危弱口令一处，建议立即改密并加固。"}
	s.installFakeLLM(fake)

	if err := s.generateTaskReport(task.ID); err != nil {
		t.Fatal(err)
	}
	rep, err := d.GetTaskReport(task.ID)
	if err != nil || rep == nil {
		t.Fatalf("GetTaskReport = (%+v, %v)", rep, err)
	}
	if rep.Status != "done" || rep.Generator != "llm" {
		t.Fatalf("row = %+v", rep)
	}
	if !strings.Contains(rep.Content, fake.text) {
		t.Errorf("LLM summary missing from report:\n%s", rep.Content)
	}
	// 摘要的事实输入必须包含发现数据。
	if !strings.Contains(fmt.Sprintf("%+v", fake.lastReq), "弱口令") {
		t.Errorf("summary prompt missing finding facts: %+v", fake.lastReq)
	}
}

func TestGenerateTaskReportLLMFailureFallsBack(t *testing.T) {
	_, s, d := newTaskReportEnv(t)
	task, err := d.CreateTaskWithOptions("", "goal", db.TaskCreateOptions{Name: "回退任务"})
	if err != nil {
		t.Fatal(err)
	}
	fake := &reportFakeProvider{text: "不应出现", fail: errors.New("llm down")}
	s.installFakeLLM(fake)

	if err := s.generateTaskReport(task.ID); err != nil {
		t.Fatal(err)
	}
	rep, err := d.GetTaskReport(task.ID)
	if err != nil || rep == nil {
		t.Fatalf("GetTaskReport = (%+v, %v)", rep, err)
	}
	if rep.Status != "done" || rep.Generator != "template" {
		t.Fatalf("row = %+v", rep)
	}
	if strings.Contains(rep.Content, "不应出现") {
		t.Error("failed LLM text must not leak into report")
	}
}

func TestReportHTTPEndpoints(t *testing.T) {
	m, s, d := newTaskReportEnv(t)
	task, err := d.CreateTaskWithOptions("", "goal", db.TaskCreateOptions{Name: "接口任务"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.AddFinding(task.ID, 0, "SQL 注入", "注入", db.SeverityCritical, "确认", "poc", "w", nil); err != nil {
		t.Fatal(err)
	}
	id := strconv.FormatInt(task.ID, 10)

	ts := httptest.NewServer(s.Handler())
	t.Cleanup(ts.Close)
	token, err := signJWT(s.jwtKey)
	if err != nil {
		t.Fatal(err)
	}
	do := func(method, path string) (*http.Response, string) {
		req, err := http.NewRequest(method, ts.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := ts.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res, string(body)
	}

	// 非终态任务手动生成 → 409。
	if res, _ := do("POST", "/api/tasks/"+id+"/report/generate"); res.StatusCode != http.StatusConflict {
		t.Fatalf("non-terminal generate = %d, want 409", res.StatusCode)
	}

	// 置终态（本测试未接 OnTaskTerminal，不会自动生成）。
	if _, err := m.SetTaskStatusGuarded(id, "done"); err != nil {
		t.Fatal(err)
	}

	// 手动生成 → generating，随后轮询到 markdown。
	res, body := do("POST", "/api/tasks/"+id+"/report/generate")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("generate = %d body=%s", res.StatusCode, body)
	}
	var env struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal([]byte(body), &env); err != nil || env.Status != "generating" {
		t.Fatalf("generate body = %q (%v)", body, err)
	}

	deadline := time.Now().Add(3 * time.Second)
	var md string
	for {
		r2, b2 := do("GET", "/api/report?task="+id)
		if strings.HasPrefix(r2.Header.Get("Content-Type"), "text/markdown") {
			md = b2
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("report never ready: ct=%q body=%q", r2.Header.Get("Content-Type"), b2)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !strings.Contains(md, "# 渗透测试报告：接口任务") {
		t.Errorf("report content missing title:\n%s", md)
	}

	// download=1 → attachment + RFC 5987 文件名。
	r3, b3 := do("GET", "/api/report?task="+id+"&download=1")
	disp := r3.Header.Get("Content-Disposition")
	if !strings.Contains(disp, "attachment") || !strings.Contains(disp, "filename*") {
		t.Errorf("disposition = %q", disp)
	}
	if !strings.Contains(b3, "# 渗透测试报告：接口任务") {
		t.Error("download body mismatch")
	}

	// 未知任务 → 404。
	if r4, _ := do("GET", "/api/report?task=999999"); r4.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown task = %d, want 404", r4.StatusCode)
	}
}
