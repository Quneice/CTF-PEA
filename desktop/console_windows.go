//go:build windows

// 桌面版子进程闪窗治理。本 exe 以 windowsgui 子系统编译——进程自身没有控制台,
// 而 Windows 对「GUI 进程 spawn 控制台程序(bash/curl/python/npx/rg…)」的默认
// 行为是给每个子进程分配一个【可见】控制台窗口:agent 每跑一次 Bash 工具、每起一个
// stdio MCP、每次 python 探测,屏幕上就闪一个黑框。
//
// 修法:启动早期给自己 AllocConsole 并 SW_HIDE——此后所有子进程默认继承这个隐藏
// 控制台,不再各自弹窗。一处修复覆盖全部 spawn 点(含 norma SDK 内部的 exec,无法
// 逐点注入 SysProcAttr)。子进程的 stdin/stdout 走管道,不受隐藏控制台影响。
package desktop

import "syscall"

var swHide uintptr = 0 // SW_HIDE

// winConsoleAPI 是决策逻辑依赖的最小 Win32 面,测试用 fake 注入。
type winConsoleAPI interface {
	GetConsoleWindow() uintptr
	AllocConsole() uintptr
	ShowWindow(hwnd, cmd uintptr) uintptr
}

type realConsoleAPI struct{}

var (
	modkernel32       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleWin = modkernel32.NewProc("GetConsoleWindow")
	procAllocConsole  = modkernel32.NewProc("AllocConsole")
	moduser32         = syscall.NewLazyDLL("user32.dll")
	procShowWindow    = moduser32.NewProc("ShowWindow")
)

func (realConsoleAPI) GetConsoleWindow() uintptr {
	h, _, _ := procGetConsoleWin.Call()
	return h
}

func (realConsoleAPI) AllocConsole() uintptr {
	ok, _, _ := procAllocConsole.Call()
	return ok
}

func (realConsoleAPI) ShowWindow(hwnd, cmd uintptr) uintptr {
	procShowWindow.Call(hwnd, cmd)
	return 0
}

// hideConsoleForChildren 实现「无控制台 → 分配并隐藏」的决策。
func hideConsoleForChildren(api winConsoleAPI) {
	if api.GetConsoleWindow() != 0 {
		return // 已有控制台(终端启动调试):子进程会继承,不会闪窗,无需动作
	}
	if api.AllocConsole() == 0 {
		return // 分配失败(极端环境):静默放弃,退回原行为
	}
	if hwnd := api.GetConsoleWindow(); hwnd != 0 {
		api.ShowWindow(hwnd, swHide)
	}
}

// HideChildConsoleWindows 是启动路径的入口(见 desktop.Boot)。
func HideChildConsoleWindows() {
	hideConsoleForChildren(realConsoleAPI{})
}
