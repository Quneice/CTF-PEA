//go:build !windows

package desktop

import "os/exec"

func hideHelperWindow(*exec.Cmd) {}

func waitParentExit(pid int) <-chan struct{} {
	ch := make(chan struct{})
	if pid <= 0 {
		close(ch)
	}
	return ch
}
