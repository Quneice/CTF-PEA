//go:build windows

package desktop

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func hideHelperWindow(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

// waitParentExit returns a channel closed when pid exits. It waits on a real
// process handle (not polling the PID) so PID reuse cannot hide a dead parent.
func waitParentExit(pid int) <-chan struct{} {
	ch := make(chan struct{})
	if pid <= 0 {
		close(ch)
		return ch
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		close(ch)
		return ch
	}
	go func() {
		defer windows.CloseHandle(h)
		for {
			ev, err := windows.WaitForSingleObject(h, 500)
			if err != nil {
				close(ch)
				return
			}
			if ev == windows.WAIT_OBJECT_0 {
				close(ch)
				return
			}
		}
	}()
	return ch
}
