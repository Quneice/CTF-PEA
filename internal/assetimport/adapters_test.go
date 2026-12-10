package assetimport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func searchWith(t *testing.T, engine string, body string, cred Credentials) (SearchResult, error) {
	t.Helper()
	return searchWithStatus(t, engine, http.StatusOK, body, cred)
}

func searchWithStatus(t *testing.T, engine string, status int, body string, cred Credentials) (SearchResult, error) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		w.Write([]byte(body)) //nolint:errcheck
	}))
	defer srv.Close()
	a, ok := Get(engine)
	if !ok {
		t.Fatalf("%s adapter missing", engine)
	}
	return a.Search(context.Background(), srv.URL, cred, `domain="example.com"`, 1, 100, nil)
}

func TestHunterSearch(t *testing.T) {
	res, err := searchWith(t, "hunter", sample(t, "hunter_search.json"),
		Credentials{Username: "user1", APIKey: "hk-secret"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 4567 || len(res.Records) != 2 {
		t.Fatalf("total/records: %d/%d", res.Total, len(res.Records))
	}
	r := res.Records[0]
	if r.Engine != "hunter" || r.URL != "https://www.example.com/" || r.IP != "198.51.100.10" || r.Port != 443 {
		t.Errorf("basic: %+v", r)
	}
	if r.Protocol != "https" || r.Domain != "www.example.com" || r.StatusCode != 200 || r.Title != "Example Corp" {
		t.Errorf("probe: %+v", r)
	}
	if len(r.Technologies) != 2 || r.Technologies[0] != "Nginx 1.20" || r.Technologies[1] != "jQuery" {
		t.Errorf("components: %v", r.Technologies)
	}
	if r.LastSeen != "2026-11-29 10:00:00" {
		t.Errorf("updated_at: %+v", r)
	}
	r2 := res.Records[1]
	if r2.Protocol != "redis" || r2.Port != 6379 || r2.StatusCode != 0 || r2.Domain != "" {
		t.Errorf("non-web record: %+v", r2)
	}
}

func TestHunterQuotaError(t *testing.T) {
	_, err := searchWith(t, "hunter", `{"code": 1011, "message": "API 调用次数达到上限", "data": null}`,
		Credentials{Username: "user1", APIKey: "hk-secret9"})
	if err == nil || !strings.Contains(err.Error(), "API 调用次数达到上限") {
		t.Fatalf("quota message lost: %v", err)
	}
	if strings.Contains(err.Error(), "hk-secret9") {
		t.Fatalf("key leaked: %v", err)
	}
}

func TestQuakeSearch(t *testing.T) {
	res, err := searchWith(t, "quake", sample(t, "quake_search.json"),
		Credentials{Token: "qk-secret"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 2345 || len(res.Records) != 1 {
		t.Fatalf("total/records: %d/%d", res.Total, len(res.Records))
	}
	r := res.Records[0]
	if r.Engine != "quake" || r.IP != "203.0.113.21" || r.Port != 443 || r.Domain != "www.example.net" {
		t.Errorf("basic: %+v", r)
	}
	if r.Title != "Example Portal" || r.Server != "Tengine" || r.StatusCode != 200 {
		t.Errorf("http: %+v", r)
	}
	if r.Country != "中国" || r.City != "北京" || r.ASN != "AS9808" || r.Org != "CMNET" {
		t.Errorf("geo/asn: %+v", r)
	}
	if r.OS != "Linux" || r.Banner == "" || r.Favicon != "987654321" {
		t.Errorf("banner/os/favicon: %+v", r)
	}
	if r.Extra["cert"] == nil || r.LastSeen != "2026-11-29T08:00:00Z" {
		t.Errorf("cert/timestamp: %+v", r)
	}
}

func TestQuakeAuthError(t *testing.T) {
	_, err := searchWith(t, "quake", `{"code": 401, "message": "token 无效", "data": []}`,
		Credentials{Token: "qk-secret9"})
	if err == nil || !strings.Contains(err.Error(), "token 无效") || strings.Contains(err.Error(), "qk-secret9") {
		t.Fatalf("quake error contract broken: %v", err)
	}
}

func TestShodanSearch(t *testing.T) {
	res, err := searchWith(t, "shodan", sample(t, "shodan_search.json"),
		Credentials{APIKey: "sd-secret"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 789 || len(res.Records) != 2 {
		t.Fatalf("total/records: %d/%d", res.Total, len(res.Records))
	}
	r := res.Records[0]
	if r.Engine != "shodan" || r.IP != "192.0.2.30" || r.Port != 8443 {
		t.Errorf("basic: %+v", r)
	}
	if r.Domain != "edge.example.org" || r.RootDomain != "example.org" {
		t.Errorf("domains: %+v", r)
	}
	if r.Title != "Edge Node" || r.Server != "nginx" || r.StatusCode != 200 {
		t.Errorf("http: %+v", r)
	}
	if r.Country != "United States" || r.City != "San Francisco" || r.ASN != "AS64512" || r.Org != "Example ISP" {
		t.Errorf("geo/asn/org: %+v", r)
	}
	if r.Banner == "" || r.Extra["cert"] == nil {
		t.Errorf("banner/cert: %+v extra=%v", r, r.Extra)
	}
	// technologies: product+version
	if len(r.Technologies) != 1 || r.Technologies[0] != "nginx 1.24" {
		t.Errorf("product mapping: %v", r.Technologies)
	}
	r2 := res.Records[1]
	if r2.Protocol != "tcp" || r2.Port != 22 || r2.Banner != "SSH-2.0-OpenSSH_9.6" {
		t.Errorf("non-http record: %+v", r2)
	}
}

func TestShodanAuthError(t *testing.T) {
	_, err := searchWithStatus(t, "shodan", http.StatusUnauthorized, `{"error": "Invalid API key"}`,
		Credentials{APIKey: "sd-secret9"})
	if err == nil || !strings.Contains(err.Error(), "Invalid API key") || strings.Contains(err.Error(), "sd-secret9") {
		t.Fatalf("shodan error contract broken: %v", err)
	}
}

// TestTransportErrorNoKeyLeak 复现终审 Critical#2:client().Do 的传输错误
// (*url.Error)内嵌完整请求 URL,而 FOFA/Hunter/Shodan 把凭据放在查询串里。
// 包装后的错误必须剥离 URL,只留底层原因。
func TestTransportErrorNoKeyLeak(t *testing.T) {
	cases := []struct {
		engine string
		cred   Credentials
	}{
		{"fofa", Credentials{Email: "x@y.com", Key: "leakme-fofa"}},
		{"hunter", Credentials{Username: "leakme-user", APIKey: "leakme-hunter"}},
		{"shodan", Credentials{APIKey: "leakme-shodan"}},
		{"quake", Credentials{Token: "leakme-quake"}},
	}
	for _, tc := range cases {
		dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		deadURL := dead.URL
		dead.Close() // 立即关闭 → 连接拒绝(传输层错误)

		a, ok := Get(tc.engine)
		if !ok {
			t.Fatalf("%s missing", tc.engine)
		}
		_, err := a.Search(context.Background(), deadURL, tc.cred, `q`, 1, 10, nil)
		if err == nil {
			t.Fatalf("%s: expected transport error", tc.engine)
		}
		msg := err.Error()
		for _, secret := range []string{tc.cred.Email, tc.cred.Key, tc.cred.APIKey, tc.cred.Token, tc.cred.Username} {
			if secret != "" && strings.Contains(msg, secret) {
				t.Fatalf("%s: key material leaked in transport error: %v", tc.engine, err)
			}
		}
		if !strings.Contains(msg, "无法连接") && !strings.Contains(msg, "请求失败") {
			t.Logf("%s error (no key, ok): %v", tc.engine, err)
		}
	}
}
