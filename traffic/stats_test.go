package traffic

import (
	"testing"

	mproxy "github.com/lqqyt2423/go-mitmproxy/proxy"
)

func withHTTPS(f *mproxy.Flow) { f.Request.URL.Scheme = "https" }

// statsAll returns a PageQuery with every optional filter unset. PageQuery uses
// -1 (not the zero value) to mean "no response-size bound".
func statsAll() PageQuery { return PageQuery{RespMin: -1, RespMax: -1} }

func statsWithHost(host string) PageQuery {
	q := statsAll()
	q.Host = host
	return q
}

// recordAt records one flow and pins its completion timestamp, so duration and
// ordering assertions do not depend on wall-clock timing.
func recordAt(t *testing.T, tr *Traffic, ts int64, f *mproxy.Flow) {
	t.Helper()
	tr.record(f)
	var id string
	if err := tr.DB().QueryRow(`SELECT id FROM exchanges ORDER BY rowid DESC LIMIT 1`).Scan(&id); err != nil {
		t.Fatalf("read recorded id: %v", err)
	}
	if _, err := tr.DB().Exec(`UPDATE exchanges SET ts=? WHERE id=?`, ts, id); err != nil {
		t.Fatalf("pin ts: %v", err)
	}
}

func findProtocol(t *testing.T, stats Stats, name string) ProtocolStat {
	t.Helper()
	for _, p := range stats.Protocols {
		if p.Name == name {
			return p
		}
	}
	t.Fatalf("protocol %q missing from %+v", name, stats.Protocols)
	return ProtocolStat{}
}

func TestStatsAggregates(t *testing.T) {
	tr, _ := openTraffic(t)

	// Host 1: two paths under the same normalized template, plus one POST.
	recordAt(t, tr, 1000, newFlow("10.0.0.1:8080", "GET", "/api/users/1",
		[]byte("0123456789"), bytesOfSize(100), withHTTPS))
	recordAt(t, tr, 1010, newFlow("10.0.0.1:8080", "GET", "/api/users/2",
		[]byte("01234567890123456789"), bytesOfSize(200), withHTTPS))
	recordAt(t, tr, 1020, newFlow("10.0.0.1:8080", "POST", "/login",
		[]byte("12345"), bytesOfSize(50), withHTTPS))
	// Host 2: plain HTTP.
	recordAt(t, tr, 1030, newFlow("example.com", "GET", "/index.html",
		[]byte("x"), []byte("yz")))

	stats, err := tr.Stats(statsAll())
	if err != nil {
		t.Fatalf("Stats: %v", err)
	}
	if stats.Count != 4 || stats.Hosts != 2 {
		t.Fatalf("count/hosts = %d/%d, want 4/2", stats.Count, stats.Hosts)
	}
	// Endpoints: /api/users/{id} + /login on host 1, /index.html on host 2.
	if stats.Endpoints != 3 {
		t.Fatalf("endpoints = %d, want 3", stats.Endpoints)
	}
	if stats.FirstTS != 1000 || stats.LastTS != 1030 || stats.DurationSeconds != 30 {
		t.Fatalf("time span = (%d,%d,%d), want (1000,1030,30)", stats.FirstTS, stats.LastTS, stats.DurationSeconds)
	}
	if stats.ReqBytes != 36 || stats.RespBytes != 352 || stats.TotalBytes != 388 {
		t.Fatalf("bytes = (%d,%d,%d), want (36,352,388)", stats.ReqBytes, stats.RespBytes, stats.TotalBytes)
	}

	https := findProtocol(t, stats, "https")
	if https.Requests != 3 || https.Bytes != 385 {
		t.Fatalf("https = %+v, want 3 requests / 385 bytes", https)
	}
	http := findProtocol(t, stats, "http")
	if http.Requests != 1 || http.Bytes != 3 {
		t.Fatalf("http = %+v, want 1 request / 3 bytes", http)
	}

	methods := map[string]int64{}
	for _, m := range stats.Methods {
		methods[m.Name] = m.Requests
	}
	if methods["GET"] != 3 || methods["POST"] != 1 {
		t.Fatalf("methods = %+v, want GET=3 POST=1", methods)
	}

	if stats.AddressTotal != 2 || len(stats.Addresses) != 2 {
		t.Fatalf("addresses = %d rows, total %d, want 2/2", len(stats.Addresses), stats.AddressTotal)
	}
	first := stats.Addresses[0]
	if first.Host != "10.0.0.1" || first.Requests != 3 || first.Bytes != 385 || first.Endpoints != 2 || first.LastTS != 1020 {
		t.Fatalf("first address = %+v, want host1 sorted by bytes", first)
	}
	second := stats.Addresses[1]
	if second.Host != "example.com" || second.Requests != 1 || second.Bytes != 3 || second.Endpoints != 1 {
		t.Fatalf("second address = %+v, want example.com", second)
	}
}

func TestStatsHonorsFilters(t *testing.T) {
	tr, _ := openTraffic(t)
	recordAt(t, tr, 1000, newFlow("10.0.0.1:8080", "GET", "/api/users/1", []byte("ab"), []byte("cdef"), withHTTPS))
	recordAt(t, tr, 1010, newFlow("example.com", "GET", "/index.html", []byte("x"), []byte("yz")))

	stats, err := tr.Stats(statsWithHost("example"))
	if err != nil {
		t.Fatalf("Stats: %v", err)
	}
	if stats.Count != 1 || stats.Hosts != 1 || stats.Endpoints != 1 || stats.TotalBytes != 3 {
		t.Fatalf("filtered stats = %+v, want only example.com", stats)
	}
	if len(stats.Protocols) != 1 || stats.Protocols[0].Name != "http" {
		t.Fatalf("protocols = %+v, want only http", stats.Protocols)
	}
	if len(stats.Addresses) != 1 || stats.Addresses[0].Host != "example.com" {
		t.Fatalf("addresses = %+v, want only example.com", stats.Addresses)
	}
}

func TestStatsEmptyIsZero(t *testing.T) {
	tr, _ := openTraffic(t)
	stats, err := tr.Stats(statsAll())
	if err != nil {
		t.Fatalf("Stats: %v", err)
	}
	if stats.Count != 0 || stats.Hosts != 0 || stats.Endpoints != 0 || stats.TotalBytes != 0 || stats.DurationSeconds != 0 {
		t.Fatalf("empty stats = %+v, want zero", stats)
	}
	if stats.Protocols == nil || stats.Methods == nil || stats.Addresses == nil {
		t.Fatalf("empty slices must be non-nil for JSON []: %+v", stats)
	}
}

// bytesOfSize returns a body of n 'a' bytes.
func bytesOfSize(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = 'a'
	}
	return b
}
