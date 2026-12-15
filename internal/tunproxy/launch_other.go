//go:build !windows

package tunproxy

// LaunchElevated is Windows-only.
func LaunchElevated(string, []string) error {
	return Errorf(CodeUnsupportedPlatform, "仅 Windows 支持 UAC 启动 TUN helper")
}
