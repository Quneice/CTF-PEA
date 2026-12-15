//go:build !windows

package tunproxy

// SnapshotAdapters is Windows-only.
func SnapshotAdapters() (AdapterSnapshot, error) {
	return nil, Errorf(CodeUnsupportedPlatform, "仅 Windows 支持读取网卡列表")
}

// SnapshotRoutes is Windows-only.
func SnapshotRoutes() ([]RouteEntry, error) {
	return nil, Errorf(CodeUnsupportedPlatform, "仅 Windows 支持读取路由表")
}
