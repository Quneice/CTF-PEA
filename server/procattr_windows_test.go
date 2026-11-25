//go:build windows

package server

import (
	"os/exec"
	"testing"
)

// hideCmdWindow 必须给命令设 CREATE_NO_WINDOW:GUI 进程里探测 curl/git、自定义
// script 工具跑 python,没有这个标志每个子进程都会弹一个可见控制台(线上闪窗)。
// Boot 层的隐藏控制台继承是主修;这里是兜底——即使继承失效也绝不闪窗。
func TestHideCmdWindowSetsCreateNoWindow(t *testing.T) {
	c := exec.Command("cmd", "/c", "echo hi")
	hideCmdWindow(c)
	if c.SysProcAttr == nil {
		t.Fatal("SysProcAttr not set")
	}
	if c.SysProcAttr.CreationFlags&createNoWindow == 0 {
		t.Fatalf("CreationFlags=%#v want CREATE_NO_WINDOW(%#x) bit set", c.SysProcAttr.CreationFlags, createNoWindow)
	}
}

// 真实执行一次:命令能跑完且进程正常退出(标志不会破坏执行)。
func TestHideCmdWindowStillRuns(t *testing.T) {
	c := exec.Command("cmd", "/c", "echo ok")
	hideCmdWindow(c)
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("run with CREATE_NO_WINDOW: %v (%s)", err, out)
	}
	if len(out) == 0 {
		t.Fatal("no output captured")
	}
}
