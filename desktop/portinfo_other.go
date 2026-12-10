//go:build !windows

package desktop

// 非 Windows 无 netstat/tasklist 诊断链;保持空实现让 boot.go 可调用。
func portHolderInfo(port int) string {
	_ = port
	return ""
}
