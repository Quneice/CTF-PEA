//go:build windows

package server

import (
	"os/exec"
	"syscall"
)

// createNoWindow = Windows CREATE_NO_WINDOW(0x08000000):子进程完全不分配控制台。
// 不引 golang.org/x/sys 只为一个常量——syscall.SysProcAttr.CreationFlags 直接吃。
const createNoWindow uint32 = 0x08000000

// hideCmdWindow 给本包内 spawn 的子命令设 CREATE_NO_WINDOW。主修是 desktop.Boot
// 启动时的隐藏控制台继承(desktop/console_windows.go),这里兜底:即使继承路径失效
// (如未来某处先 FreeConsole),ctf-pentest 自己 spawn 的 python 探测/自定义 script 工具
// 也不会闪窗。
func hideCmdWindow(c *exec.Cmd) {
	if c == nil {
		return
	}
	if c.SysProcAttr == nil {
		c.SysProcAttr = &syscall.SysProcAttr{}
	}
	c.SysProcAttr.CreationFlags |= createNoWindow
}
