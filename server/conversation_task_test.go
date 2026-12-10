package server

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/Quneice/CTF-PEA/agent"
)

func TestConversationTaskBindingHTTPAndTools(t *testing.T) {
	s, recorded, request := trafficEvidenceServer(t)
	finding, err := s.m.pg.GetFinding(recorded.FindingID)
	if err != nil || finding == nil || finding.TaskID == nil {
		t.Fatalf("fixture finding/task: %+v err=%v", finding, err)
	}
	taskID := *finding.TaskID

	// 创建时绑定任务
	r := request("POST", "/api/conversations",
		fmt.Sprintf(`{"agent_key":"recon","title":"任务对话","task_id":%d}`, taskID))
	if r.Code != 200 {
		t.Fatalf("create conversation status=%d body=%s", r.Code, r.Body)
	}
	var conv struct {
		ID     int64  `json:"id"`
		TaskID *int64 `json:"task_id"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &conv); err != nil {
		t.Fatal(err)
	}
	if conv.TaskID == nil || *conv.TaskID != taskID {
		t.Fatalf("created task_id = %v, want %d", conv.TaskID, taskID)
	}

	// 列表带 task_id
	r = request("GET", "/api/conversations", "")
	if r.Code != 200 {
		t.Fatalf("list status=%d", r.Code)
	}
	var list struct {
		Conversations []struct {
			ID     int64  `json:"id"`
			TaskID *int64 `json:"task_id"`
		} `json:"conversations"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, it := range list.Conversations {
		if it.ID == conv.ID {
			found = it.TaskID != nil && *it.TaskID == taskID
		}
	}
	if !found {
		t.Fatalf("list did not return task binding: %s", r.Body)
	}

	// 解绑 → null
	r = request("PATCH", fmt.Sprintf("/api/conversations/%d/task", conv.ID), `{"task_id":null}`)
	if r.Code != 200 {
		t.Fatalf("clear task status=%d body=%s", r.Code, r.Body)
	}
	var cleared struct {
		TaskID *int64 `json:"task_id"`
	}
	if err := json.Unmarshal(r.Body.Bytes(), &cleared); err != nil || cleared.TaskID != nil {
		t.Fatalf("clear task = %v err=%v", cleared.TaskID, err)
	}

	// 非法任务拒绝
	r = request("PATCH", fmt.Sprintf("/api/conversations/%d/task", conv.ID), `{"task_id":999000111}`)
	if r.Code != 400 {
		t.Fatalf("unknown task status=%d body=%s", r.Code, r.Body)
	}
	// 缺少字段拒绝
	r = request("PATCH", fmt.Sprintf("/api/conversations/%d/task", conv.ID), `{}`)
	if r.Code != 400 {
		t.Fatalf("missing task_id status=%d body=%s", r.Code, r.Body)
	}

	// 任务上下文工具:带 TaskID 的 run 才能拿到 record_fact 等任务域工具。
	tools, _ := s.chatTaskTools(context.Background(), "recon")
	if len(tools) != 0 {
		t.Fatalf("task-less ctx produced %d task tools", len(tools))
	}
	ctx := agent.WithRunInfo(context.Background(), agent.RunInfo{TaskID: taskID})
	tools, _ = s.chatTaskTools(ctx, "recon")
	if len(tools) == 0 {
		t.Fatal("task-linked ctx produced no domain tools")
	}
	names := map[string]bool{}
	for _, tool := range tools {
		names[tool.Name()] = true
	}
	for _, want := range []string{"record_fact", "insert_assets", "list_assets"} {
		if !names[want] {
			t.Fatalf("task tools missing %s: %v", want, names)
		}
	}

	// Full resolution: only tools bound to the recon agent survive.
	resolved := agent.ToolResolve(ctx, "recon", tools)
	resolvedNames := map[string]bool{}
	for _, tool := range resolved {
		resolvedNames[tool.Name()] = true
	}
	if !resolvedNames["record_fact"] || !resolvedNames["insert_assets"] {
		t.Fatalf("ToolResolve dropped task tools bound to recon: %v", resolvedNames)
	}
	if resolvedNames["add_intent"] {
		t.Fatalf("ToolResolve kept add_intent, which is not bound to recon: %v", resolvedNames)
	}
}
