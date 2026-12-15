//go:build windows

package tunproxy

import (
	"errors"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

// ClassifyLaunchError maps a ShellExecuteW error to a stable tunproxy code.
func ClassifyLaunchError(err error) error {
	if err == nil {
		return nil
	}
	var errno syscall.Errno
	if errors.As(err, &errno) && uint32(errno) == 1223 {
		return Errorf(CodeElevationCancelled, "用户取消了 UAC 授权")
	}
	s := strings.ToLower(err.Error())
	if strings.Contains(s, "cancel") || strings.Contains(s, "1223") {
		return Errorf(CodeElevationCancelled, "用户取消了 UAC 授权")
	}
	return Errorf(CodeHelperFailed, "启动 TUN helper 失败: %v", err)
}

// LaunchElevated runs exePath with args via ShellExecuteW("runas"), hidden.
func LaunchElevated(exePath string, args []string) error {
	exePath = strings.TrimSpace(exePath)
	if exePath == "" {
		return Errorf(CodeHelperFailed, "TUN helper 可执行文件路径为空")
	}
	verb, err := windows.UTF16PtrFromString("runas")
	if err != nil {
		return Errorf(CodeHelperFailed, "编码 UAC 参数失败: %v", err)
	}
	file, err := windows.UTF16PtrFromString(exePath)
	if err != nil {
		return Errorf(CodeHelperFailed, "编码 helper 路径失败: %v", err)
	}
	var argsPtr *uint16
	if len(args) > 0 {
		argsPtr, err = windows.UTF16PtrFromString(buildElevatedArgs(args))
		if err != nil {
			return Errorf(CodeHelperFailed, "编码 helper 参数失败: %v", err)
		}
	}
	if err := windows.ShellExecute(0, verb, file, argsPtr, nil, windows.SW_HIDE); err != nil {
		return ClassifyLaunchError(err)
	}
	return nil
}
