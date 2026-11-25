//go:build windows

package desktop

import "testing"

// fakeConsoleAPI 记录调用,驱动决策逻辑测试(不碰真实 Win32)。
type fakeConsoleAPI struct {
	console       uintptr // GetConsoleWindow 返回值(每次调用推进)
	allocOK       uintptr // AllocConsole 返回值
	allocCalls    int
	showCalls     []uintptr // 每次 ShowWindow 的 (hwnd, cmd)
	getCalls      int
}

func (f *fakeConsoleAPI) GetConsoleWindow() uintptr {
	f.getCalls++
	switch f.getCalls {
	case 1:
		return f.console
	default:
		if f.allocOK != 0 {
			return 0xdead // AllocConsole 成功后窗口存在
		}
		return 0
	}
}

func (f *fakeConsoleAPI) AllocConsole() uintptr {
	f.allocCalls++
	return f.allocOK
}

func (f *fakeConsoleAPI) ShowWindow(hwnd, cmd uintptr) uintptr {
	f.showCalls = append(f.showCalls, hwnd, cmd)
	return 0
}

// GUI 进程无控制台:必须 AllocConsole 给子进程一个可继承的(隐藏)控制台,
// 否则每个 bash/curl/python 子进程都会自己弹一个可见控制台窗口(线上闪窗问题)。
func TestHideConsoleAllocatesAndHidesWhenNoneExists(t *testing.T) {
	f := &fakeConsoleAPI{console: 0, allocOK: 1}
	hideConsoleForChildren(f)
	if f.allocCalls != 1 {
		t.Fatalf("AllocConsole calls=%d want 1", f.allocCalls)
	}
	if len(f.showCalls) != 2 {
		t.Fatalf("ShowWindow calls=%d want 1 (hwnd+cmd)", len(f.showCalls))
	}
	if f.showCalls[1] != swHide {
		t.Fatalf("ShowWindow cmd=%d want SW_HIDE(%d)", f.showCalls[1], swHide)
	}
}

// 已有控制台(终端里启动调试):跳过 AllocConsole——子进程继承现成控制台,不会闪窗;
// 再 Alloc 会失败且重复隐藏多余。
func TestHideConsoleSkipsWhenConsoleExists(t *testing.T) {
	f := &fakeConsoleAPI{console: 0x1234}
	hideConsoleForChildren(f)
	if f.allocCalls != 0 {
		t.Fatalf("AllocConsole calls=%d want 0 (console already attached)", f.allocCalls)
	}
	if len(f.showCalls) != 0 {
		t.Fatalf("ShowWindow calls=%d want 0", len(f.showCalls))
	}
}

// AllocConsole 失败(极端环境):静默放弃,不 panic 不隐藏任何东西。
func TestHideConsoleToleratesAllocFailure(t *testing.T) {
	f := &fakeConsoleAPI{console: 0, allocOK: 0}
	hideConsoleForChildren(f)
	if f.allocCalls != 1 || len(f.showCalls) != 0 {
		t.Fatalf("alloc=%d show=%d want alloc=1 show=0", f.allocCalls, len(f.showCalls))
	}
}
