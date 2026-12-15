package assetimport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func sample(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// TestFOFASearch replays a real-shaped FOFA response and asserts positional
// field mapping into EngineRecord.
func TestFOFASearch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/search/all" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		if got := r.URL.Query().Get("email"); got != "ops@example.com" {
			t.Errorf("email missing: %q", got)
		}
		if got := r.URL.Query().Get("key"); got != "secretkey" {
			t.Errorf("key missing: %q", got)
		}
		q := r.URL.Query().Get("qbase64")
		if q == "" {
			t.Error("qbase64 empty")
		}
		if f := r.URL.Query().Get("fields"); strings.Contains(f, "lastupdatetime") {
			t.Errorf("fields must not request lastupdatetime (FOFA 820001 on low-tier accounts): %q", f)
		}
		w.Write([]byte(sample(t, "fofa_search.json"))) //nolint:errcheck
	}))
	defer srv.Close()

	fofa, ok := Get("fofa")
	if !ok {
		t.Fatal("fofa adapter missing")
	}
	res, err := fofa.Search(context.Background(), srv.URL,
		Credentials{Email: "ops@example.com", Key: "secretkey"},
		`domain="example.io"`, 1, 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 12034 {
		t.Errorf("total: %d", res.Total)
	}
	if len(res.Records) != 2 {
		t.Fatalf("records: %d", len(res.Records))
	}
	r := res.Records[0]
	if r.Engine != "fofa" || r.IP != "203.0.113.10" || r.Port != 443 {
		t.Errorf("basic fields: %+v", r)
	}
	if r.Protocol != "https" || r.Domain != "example.io" || r.URL != "https://www.example.io/" {
		t.Errorf("host fields: %+v", r)
	}
	if r.Title != "Example Site — Home" || r.Server != "nginx" || r.OS != "Linux" {
		t.Errorf("probe fields: %+v", r)
	}
	if r.ICP != "京ICP备2026001号" || r.Country != "中国" || r.City != "杭州" {
		t.Errorf("geo/icp: %+v", r)
	}
	if r.ASN != "AS4134" || r.Org != "CHINANET-ZJ" {
		t.Errorf("asn/org: %+v", r)
	}
	if r.Banner == "" || r.Extra["cert"] != "CN=www.example.io,Issuer=R3" || r.Favicon != "1234567890" {
		t.Errorf("banner/cert/favicon: %+v extra=%v", r, r.Extra)
	}
	if r.LastSeen != "" {
		t.Errorf("LastSeen must stay empty without lastupdatetime: %+v", r)
	}
	// second record with empty fields stays zero-valued, not "0"/garbage
	r2 := res.Records[1]
	if r2.ICP != "" || r2.OS != "" || r2.Port != 8443 || r2.Country != "美国" {
		t.Errorf("empty-field mapping: %+v", r2)
	}
}

// TestFOFAAuthError: the platform error message surfaces, the key never does.
func TestFOFAAuthError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"error": true, "errmsg": "邮箱或密码错误", "results": []}`)) //nolint:errcheck
	}))
	defer srv.Close()

	fofa, _ := Get("fofa")
	_, err := fofa.Search(context.Background(), srv.URL,
		Credentials{Email: "ops@example.com", Key: "supersecret9"},
		`domain="example.io"`, 1, 10, nil)
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(err.Error(), "邮箱或密码错误") {
		t.Errorf("platform errmsg lost: %v", err)
	}
	if strings.Contains(err.Error(), "supersecret9") {
		t.Errorf("key leaked in error: %v", err)
	}
}

func TestRegistry(t *testing.T) {
	a, ok := Get("fofa")
	if !ok || a.Name() != "fofa" {
		t.Fatalf("fofa adapter missing")
	}
	if _, ok := Get("nosuch"); ok {
		t.Fatal("unknown adapter must not resolve")
	}
	if len(Names()) < 1 {
		t.Fatal("Names() empty")
	}
}
