package tunproxy

import (
	"net/netip"
	"strings"
)

// AdapterInfo is one network interface in a snapshot.
type AdapterInfo struct {
	Index       uint32
	Name        string
	Description string
}

// AdapterSnapshot is a process-local list of network adapters.
type AdapterSnapshot []AdapterInfo

// RouteEntry is one IPv4/IPv6 route row relevant to TUN verification.
type RouteEntry struct {
	InterfaceIndex uint32
	Destination    netip.Prefix
}

func isTunLikeAdapter(a AdapterInfo) bool {
	s := strings.ToLower(a.Name + " " + a.Description)
	for _, marker := range []string{"wintun", "mihomo", "clash", "sing-tun", "tun"} {
		if strings.Contains(s, marker) {
			return true
		}
	}
	return false
}

// VerifyTunCoverage checks that a new TUN-like adapter appeared and that
// default-route coverage (prefix length <= 1, or /0) points at it. IPv6 is
// required when requireIPv6 is set.
func VerifyTunCoverage(before, after AdapterSnapshot, routes []RouteEntry, requireIPv6 bool) error {
	beforeSet := map[uint32]bool{}
	for _, a := range before {
		beforeSet[a.Index] = true
	}
	newSet := map[uint32]bool{}
	for _, a := range after {
		if a.Index != 0 && !beforeSet[a.Index] && isTunLikeAdapter(a) {
			newSet[a.Index] = true
		}
	}
	if len(newSet) == 0 {
		return Errorf(CodeTunSetupFailed, "未检测到 mihomo TUN 网卡（auto-route 未生效）")
	}
	var v4, v6 bool
	for _, r := range routes {
		if !newSet[r.InterfaceIndex] || !r.Destination.IsValid() {
			continue
		}
		if r.Destination.Bits() > 1 {
			continue
		}
		addr := r.Destination.Addr()
		if addr.Is4() {
			v4 = true
		} else if addr.Is6() && !addr.Is4In6() {
			v6 = true
		}
	}
	if !v4 {
		return Errorf(CodeTunSetupFailed, "IPv4 默认路由未指向 TUN 网卡")
	}
	if requireIPv6 && !v6 {
		return Errorf(CodeTunSetupFailed, "IPv6 默认路由未指向 TUN 网卡")
	}
	return nil
}

// CheckTunReady snapshots live adapters/routes and verifies TUN coverage.
func CheckTunReady(before AdapterSnapshot, requireIPv6 bool) error {
	after, err := SnapshotAdapters()
	if err != nil {
		return Errorf(CodeTunSetupFailed, "读取网卡列表失败: %v", err)
	}
	routes, err := SnapshotRoutes()
	if err != nil {
		return Errorf(CodeTunSetupFailed, "读取路由表失败: %v", err)
	}
	return VerifyTunCoverage(before, after, routes, requireIPv6)
}
