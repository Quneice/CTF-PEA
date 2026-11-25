//go:build !windows

package server

import "os/exec"

// 非 Windows 无控制台分配问题,保持空实现以让跨平台文件可调用。
func hideCmdWindow(c *exec.Cmd) {
	_ = c
}
