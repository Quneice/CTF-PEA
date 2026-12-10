package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/db"
)

// 2026-12-05 缓存重构:意图/锚定资产/启动指令从 system prompt 迁到首轮 user 消息
// —— system 只留 session 级稳定块(角色+约束+侦察情报)吃 prompt-cache;
// per-intent 数据进 user 首轮(同一 run 内仍在场,跨 worker 前缀可复用)。

func TestWorkerStartUserMessage(t *testing.T) {
	intent := &db.Node{ID: 42, Payload: json.RawMessage(`"扫描 example.io 的子域名"`)}
	block := renderIntentTask(intent)
	overview := "\n\n【全局探索态势…】{...}"

	start := workerStartUserMessage(block, "\n\n目标资产:[{...}]", overview)
	if !strings.Contains(start, "扫描 example.io 的子域名") {
		t.Fatal("intent payload must ride the first user message")
	}
	if !strings.Contains(start, "开始执行上面这条意图") {
		t.Fatal("launch instruction must be in the user message")
	}
	if !strings.Contains(start, "目标资产") {
		t.Fatal("anchored assets block must be in the user message")
	}
	// 意图(职责)在态势(可降级的大局信息)之前
	if strings.Index(start, "你领到的意图") > strings.Index(start, "全局探索态势") {
		t.Fatal("intent must precede the overview")
	}

	// overview 为空(marshal 失败降级)也不产生空启动消息,指令仍在
	start2 := workerStartUserMessage(block, "", "")
	if !strings.Contains(start2, "开始执行上面这条意图") {
		t.Fatal("empty overview must not drop the launch instruction")
	}
}

func TestWorkerResumeInput(t *testing.T) {
	intents := renderIntentTask(&db.Node{ID: 7, Payload: json.RawMessage(`"老会话补意图"`)})

	// 新格式 transcript:意图已在首轮 user → 不重发
	if got := workerResumeInput("继续执行。", true, intents); got != "继续执行。" {
		t.Fatalf("new-format transcript must not re-send intent: %q", got)
	}
	// 旧格式 transcript(意图只在旧 system,不随 transcript 恢复)→ 必须补发意图块,
	// 否则模型丢了唯一职责
	got := workerResumeInput("继续执行。", false, intents)
	if !strings.Contains(got, "继续执行。") || !strings.Contains(got, "老会话补意图") {
		t.Fatalf("legacy transcript must restate the intent: %q", got)
	}
}

func TestWorkerTranscriptHasIntent(t *testing.T) {
	intents := renderIntentTask(&db.Node{ID: 3, Payload: json.RawMessage(`"x"`)})
	msgs := []llm.Message{llm.UserText("前置消息" + intents)}
	if !workerTranscriptHasIntent(msgs) {
		t.Fatal("transcript carrying intent must be detected")
	}
	if workerTranscriptHasIntent([]llm.Message{llm.UserText("没有意图的消息")}) {
		t.Fatal("plain transcript must not be detected as intent-carrying")
	}
	if workerTranscriptHasIntent(nil) {
		t.Fatal("empty transcript must be false")
	}
}

func TestWorkerSystemUsesPhasePrompt(t *testing.T) {
	recon := workerSystem("recon", "", "", t.TempDir(), t.TempDir())
	if !strings.Contains(recon, "信息收集") || !strings.Contains(recon, "recon") {
		t.Fatalf("recon prompt missing phase identity:\n%s", recon[:min(len(recon), 300)])
	}
	generic := workerSystem("worker", "", "", t.TempDir(), t.TempDir())
	if !strings.Contains(generic, "执行者") {
		t.Fatalf("generic worker prompt changed:\n%s", generic[:min(len(generic), 300)])
	}
}

func TestWorkerAgentKeyDefaultsToWorker(t *testing.T) {
	w := NewWorker(nil, "", "", nil, 0, 0)
	if w.agentKey != "worker" {
		t.Fatalf("default agentKey = %q", w.agentKey)
	}
	w.SetAgentKey("exploit")
	if w.agentKey != "exploit" {
		t.Fatalf("SetAgentKey = %q", w.agentKey)
	}
	w.SetAgentKey("")
	if w.agentKey != "worker" {
		t.Fatalf("empty SetAgentKey = %q", w.agentKey)
	}
}
