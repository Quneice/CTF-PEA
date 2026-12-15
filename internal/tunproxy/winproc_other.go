//go:build !windows

package tunproxy

import "context"

// ResolveLocalListenerProcesses is Windows-only.
func ResolveLocalListenerProcesses(_ context.Context, _ CommandRunner, _ []int) (map[int]LocalProcess, error) {
	return nil, Errorf(CodeUnsupportedPlatform, "仅 Windows 支持解析本地代理进程")
}
