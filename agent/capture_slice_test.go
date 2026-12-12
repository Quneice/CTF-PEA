package agent

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Autumn-27/norma/agentcore"
	"github.com/Autumn-27/norma/llm"
	"github.com/Autumn-27/norma/tool"
)

// 2026-12-05 流式渲染:长文本回答不再憋到回合结束——text delta 按时间片以
// text_partial 活动提前发出(前端 running 时渐进渲染);KindResult 仍携带完整
// 回答,已切片的回答不再整条重复落 "text"(避免完成后双份渲染)。

func sliceTestProvider(deltas []string) captureUsageProvider {
	return captureUsageProvider{stream: func(_ context.Context, yield func(llm.StreamEvent, error) bool) {
		for _, d := range deltas {
			if !yield(llm.StreamEvent{Type: llm.SETextDelta, Text: d}, nil) {
				return
			}
		}
		yield(llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn"}, nil)
	}}
}

func kindsOf(activities []db.Activity) map[string]int {
	out := map[string]int{}
	for _, a := range activities {
		out[a.Kind]++
	}
	return out
}

func resultDetailOf(activities []db.Activity) string {
	for _, a := range activities {
		if a.Kind == "result" {
			return a.Detail
		}
	}
	return ""
}

func TestCaptureSliceFlushPartialText(t *testing.T) {
	oldEvery := textPartialFlushEvery
	textPartialFlushEvery = 0 // 每个 delta 都满足时间片条件(确定性)
	defer func() { textPartialFlushEvery = oldEvery }()

	const answer = "第一段第二段第三段"
	var activities []db.Activity
	final, _, err := captureRun(context.Background(),
		agentcore.Options{Provider: sliceTestProvider([]string{"第一段", "第二段", "第三段"}), MaxTurns: 1},
		"test", func(a db.Activity) { activities = append(activities, a) })
	if err != nil {
		t.Fatal(err)
	}
	if final != answer {
		t.Fatalf("final=%q want %q", final, answer)
	}

	kinds := kindsOf(activities)
	if kinds["text_partial"] == 0 {
		t.Fatal("expected at least one text_partial slice")
	}
	// 关键去重:切片后的最终回答不得再整条落 "text"(result 已携带全文)
	if kinds["text"] != 0 {
		t.Fatalf("sliced answer must not duplicate as text records: %d", kinds["text"])
	}
	if got := resultDetailOf(activities); got != answer {
		t.Fatalf("result detail=%q want %q", got, answer)
	}
}

func TestCaptureNoSliceKeepsTextRecord(t *testing.T) {
	// 默认间隔内完成的短回答:行为与旧版一致——回合文本与 Terminal.Text 相同被
	// 去重,由 result 行承载全文;无 partial。
	oldEvery := textPartialFlushEvery
	textPartialFlushEvery = 10 * time.Minute
	defer func() { textPartialFlushEvery = oldEvery }()

	var activities []db.Activity
	if _, _, err := captureRun(context.Background(),
		agentcore.Options{Provider: sliceTestProvider([]string{"短回答"}), MaxTurns: 1},
		"test", func(a db.Activity) { activities = append(activities, a) }); err != nil {
		t.Fatal(err)
	}
	kinds := kindsOf(activities)
	if kinds["text_partial"] != 0 {
		t.Fatalf("unsliced short answer must not emit partials: kinds=%v", kinds)
	}
	if got := resultDetailOf(activities); got != "短回答" {
		t.Fatalf("result detail=%q want 短回答", got)
	}
}

func TestCaptureSliceAtToolBoundaryKeepsFullTextRecord(t *testing.T) {
	// 工具调用边界打断已切片的缓冲:余量随完整原文落一条 "text",
	// 历史不丢 mid-turn 文本(partials 仅 running 可见,完成后由该条承载)。
	oldEvery := textPartialFlushEvery
	textPartialFlushEvery = 0
	defer func() { textPartialFlushEvery = oldEvery }()

	turn := 0
	provider := captureUsageProvider{stream: func(_ context.Context, yield func(llm.StreamEvent, error) bool) {
		turn++
		var events []llm.StreamEvent
		if turn == 1 {
			events = []llm.StreamEvent{
				{Type: llm.SETextDelta, Text: "先分析一下"},
				{Type: llm.SEToolUseStart, ToolID: "slice-call", ToolName: "SliceProbe"},
				{Type: llm.SEToolInputJSON, Text: `{}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			}
		} else {
			events = []llm.StreamEvent{
				{Type: llm.SETextDelta, Text: "收尾结论"},
				{Type: llm.SEMessageDelta, StopReason: "end_turn"},
			}
		}
		for _, ev := range events {
			if !yield(ev, nil) {
				return
			}
		}
	}}
	probe := tool.Build(tool.Spec{Name: "SliceProbe", Schema: map[string]any{"type": "object"},
		Run: func(context.Context, json.RawMessage, *tool.ToolContext) (tool.Result, error) {
			return tool.Text("probe ok"), nil
		},
	})

	var activities []db.Activity
	if _, _, err := captureRun(context.Background(),
		agentcore.Options{Provider: provider, Tools: []tool.CoreTool{probe}, MaxTurns: 2}, "test", func(a db.Activity) {
			activities = append(activities, a)
		}); err != nil {
		t.Fatal(err)
	}

	// 去重后,mid-turn 文本由其回合的 result 行承载(与旧版一致):非 partial 记录里
	// 恰好一条 Detail=="先分析一下",partial 已发的不与之重复成两份非 partial。
	preambleRecords := 0
	for _, a := range activities {
		if a.Kind != "text_partial" && a.Detail == "先分析一下" {
			preambleRecords++
		}
	}
	if preambleRecords != 1 {
		t.Fatalf("mid-turn sliced text must land exactly one non-partial record, got %d", preambleRecords)
	}
	var finalDetail string
	for _, a := range activities {
		if a.Kind == "result" {
			finalDetail = a.Detail // 最后一回合的 result
		}
	}
	if finalDetail != "收尾结论" {
		t.Fatalf("final result detail=%q", finalDetail)
	}
}
