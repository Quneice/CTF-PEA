package agent

import (
	"strings"
	"testing"
)

// fakeChecker 是 ScopeChecker 的最小实现，后缀边界语义与 TaskScopeChecker 一致。
type fakeChecker struct{ enforce bool }

func (f fakeChecker) Enforce() bool { return f.enforce }

func (f fakeChecker) Check(target string) (bool, string) {
	if target == "example.com" || strings.HasSuffix(target, ".example.com") {
		return true, ""
	}
	return false, "不在授权范围"
}

func TestReconContextBlockBranches(t *testing.T) {
	orig := ReconContextProvider
	defer func() { ReconContextProvider = orig }()

	// 1) nil provider → 空块。
	ReconContextProvider = nil
	if got := reconContextBlock(nil, 7); got != "" {
		t.Fatalf("nil provider 应返回空, got %q", got)
	}

	// 2) nil checker（无 scope）→ provider 收到 nil check（近期记录回退）+ 原样 taskID。
	var gotCheck func(string) (bool, string)
	var gotTaskID int64
	ReconContextProvider = func(c func(string) (bool, string), taskID int64) string {
		gotCheck, gotTaskID = c, taskID
		return "BLOCK-NIL"
	}
	if got := reconContextBlock(nil, 7); got != "BLOCK-NIL" {
		t.Fatalf("nil checker 分支失败: %q", got)
	}
	if gotCheck != nil || gotTaskID != 7 {
		t.Fatalf("nil checker 应传 (nil check, 原样 taskID), got taskID=%d", gotTaskID)
	}

	// 3) Enforce()=false（任务无显式网络 scope）→ 同样传 nil。
	ReconContextProvider = func(c func(string) (bool, string), taskID int64) string {
		gotCheck, gotTaskID = c, taskID
		return "BLOCK-DISABLED"
	}
	if got := reconContextBlock(fakeChecker{enforce: false}, 9); got != "BLOCK-DISABLED" {
		t.Fatalf("Enforce=false 分支失败: %q", got)
	}
	if gotCheck != nil || gotTaskID != 9 {
		t.Fatalf("Enforce=false 应传 (nil check, 原样 taskID), got taskID=%d", gotTaskID)
	}

	// 4) Enforce()=true → provider 收到 checker.Check 本体。
	ReconContextProvider = func(c func(string) (bool, string), taskID int64) string {
		gotCheck, gotTaskID = c, taskID
		return "BLOCK-SCOPED"
	}
	if got := reconContextBlock(fakeChecker{enforce: true}, 11); got != "BLOCK-SCOPED" {
		t.Fatalf("Enforce=true 分支失败: %q", got)
	}
	if gotCheck == nil || gotTaskID != 11 {
		t.Fatalf("Enforce=true 应传入 check 函数与 taskID, got taskID=%d", gotTaskID)
	}
	if ok, _ := gotCheck("sub.example.com"); !ok {
		t.Fatal("check 函数未接通（子域应放行）")
	}
	if ok, _ := gotCheck("notexample.com"); ok {
		t.Fatal("check 函数未接通（诱饵域名应拒绝）")
	}
}

// TestReconContextRenderStable 钉住 session-fixed 约束：同输入两次渲染字节一致，
// 不得掺入每次变化的时钟，否则破坏 prompt cache 边界。
func TestReconContextRenderStable(t *testing.T) {
	orig := ReconContextProvider
	defer func() { ReconContextProvider = orig }()
	ReconContextProvider = func(func(string) (bool, string), int64) string {
		return "<recon-context>\n# example.com（2026-12-02 10:00）\n</recon-context>"
	}
	a := reconContextBlock(nil, 3)
	b := reconContextBlock(nil, 3)
	if a != b || a == "" {
		t.Fatalf("两次渲染应字节一致且非空: %q vs %q", a, b)
	}
}
