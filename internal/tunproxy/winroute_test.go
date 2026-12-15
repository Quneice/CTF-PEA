package tunproxy

import (
	"net/netip"
	"testing"
)

func TestVerifyTunCoverage(t *testing.T) {
	before := AdapterSnapshot{{Index: 1, Name: "Ethernet", Description: "Intel"}}
	after := AdapterSnapshot{{Index: 1, Name: "Ethernet", Description: "Intel"}, {Index: 7, Name: "Mihomo", Description: "Wintun"}}
	okV4 := []RouteEntry{
		{InterfaceIndex: 7, Destination: netip.MustParsePrefix("0.0.0.0/1")},
		{InterfaceIndex: 7, Destination: netip.MustParsePrefix("128.0.0.0/1")},
	}
	okV6 := []RouteEntry{
		{InterfaceIndex: 7, Destination: netip.MustParsePrefix("::/1")},
		{InterfaceIndex: 7, Destination: netip.MustParsePrefix("8000::/1")},
	}
	cases := []struct {
		name     string
		before   AdapterSnapshot
		after    AdapterSnapshot
		routes   []RouteEntry
		require6 bool
		wantErr  string
	}{
		{name: "v4 split routes", before: before, after: after, routes: okV4},
		{name: "default route counts", before: before, after: after, routes: []RouteEntry{{InterfaceIndex: 7, Destination: netip.MustParsePrefix("0.0.0.0/0")}}},
		{name: "no new adapter", before: before, after: before, routes: okV4, wantErr: CodeTunSetupFailed},
		{name: "routes on old adapter", before: before, after: after, routes: []RouteEntry{{InterfaceIndex: 1, Destination: netip.MustParsePrefix("0.0.0.0/1")}}, wantErr: CodeTunSetupFailed},
		{name: "unrelated new adapter rejected", before: before, after: AdapterSnapshot{{Index: 1, Name: "Ethernet", Description: "Intel"}, {Index: 9, Name: "Ethernet 2", Description: "USB Tethering"}}, routes: []RouteEntry{{InterfaceIndex: 9, Destination: netip.MustParsePrefix("0.0.0.0/0")}}, wantErr: CodeTunSetupFailed},
		{name: "missing v6 when required", before: before, after: after, routes: okV4, require6: true, wantErr: CodeTunSetupFailed},
		{name: "v6 routes present", before: before, after: after, routes: append(append([]RouteEntry{}, okV4...), okV6...), require6: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := VerifyTunCoverage(tc.before, tc.after, tc.routes, tc.require6)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if CodeOf(err) != tc.wantErr {
				t.Fatalf("err = %v, want %s", err, tc.wantErr)
			}
		})
	}
}
