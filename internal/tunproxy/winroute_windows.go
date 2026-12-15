//go:build windows

package tunproxy

import (
	"fmt"
	"net/netip"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// SnapshotAdapters enumerates current network adapters via GetAdaptersAddresses.
func SnapshotAdapters() (AdapterSnapshot, error) {
	flags := uint32(windows.GAA_FLAG_SKIP_UNICAST | windows.GAA_FLAG_SKIP_ANYCAST |
		windows.GAA_FLAG_SKIP_MULTICAST | windows.GAA_FLAG_SKIP_DNS_SERVER)
	var size uint32
	err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, flags, 0, nil, &size)
	if size == 0 {
		if err != nil {
			return nil, err
		}
		return nil, nil
	}
	buf := make([]byte, size)
	first := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0]))
	if err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, flags, 0, first, &size); err != nil {
		return nil, err
	}
	var out AdapterSnapshot
	for p := first; p != nil; p = p.Next {
		out = append(out, AdapterInfo{
			Index:       p.IfIndex,
			Name:        windows.UTF16PtrToString(p.FriendlyName),
			Description: windows.UTF16PtrToString(p.Description),
		})
	}
	runtime.KeepAlive(buf)
	return out, nil
}

// SnapshotRoutes enumerates IPv4 and IPv6 routes via GetIpForwardTable2.
func SnapshotRoutes() ([]RouteEntry, error) {
	var out []RouteEntry
	for _, family := range []uint16{windows.AF_INET, windows.AF_INET6} {
		var table *windows.MibIpForwardTable2
		if err := windows.GetIpForwardTable2(family, &table); err != nil {
			return nil, err
		}
		if table != nil {
			rows := table.Rows()
			for i := range rows {
				prefix, err := prefixFromRow(&rows[i])
				if err != nil {
					continue
				}
				out = append(out, RouteEntry{
					InterfaceIndex: rows[i].InterfaceIndex,
					Destination:    prefix,
				})
			}
			windows.FreeMibTable(unsafe.Pointer(table))
		}
	}
	return out, nil
}

func prefixFromRow(r *windows.MibIpForwardRow2) (netip.Prefix, error) {
	p := &r.DestinationPrefix
	if p.PrefixLength > 128 {
		return netip.Prefix{}, fmt.Errorf("prefix length too long: %d", p.PrefixLength)
	}
	var addr netip.Addr
	switch p.Prefix.Family {
	case windows.AF_INET:
		v4 := (*windows.RawSockaddrInet4)(unsafe.Pointer(&p.Prefix))
		var a4 [4]byte
		copy(a4[:], v4.Addr[:])
		addr = netip.AddrFrom4(a4)
	case windows.AF_INET6:
		v6 := (*windows.RawSockaddrInet6)(unsafe.Pointer(&p.Prefix))
		var a6 [16]byte
		copy(a6[:], v6.Addr[:])
		addr = netip.AddrFrom16(a6)
	default:
		return netip.Prefix{}, fmt.Errorf("unsupported address family %d", p.Prefix.Family)
	}
	prefix, err := addr.Prefix(int(p.PrefixLength))
	if err != nil {
		return netip.Prefix{}, err
	}
	return prefix, nil
}
