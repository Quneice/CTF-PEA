package assetimport

import (
	"testing"
)

// TestExpandRecord: one FOFA-shaped record with IP expands into
// subdomain + http service + ip rows, geo riding the ip row only.
func TestExpandRecord(t *testing.T) {
	r := EngineRecord{
		Engine: "fofa", IP: "203.0.113.10", Port: 443, Protocol: "https",
		Domain: "www.example.io", URL: "https://www.example.io/",
		Title: "Home", Server: "nginx", OS: "Linux",
		Country: "中国", City: "杭州", ASN: "AS4134", Org: "CHINANET",
		ICP:     "京ICP备1号", Favicon: "123", StatusCode: 200,
		Technologies: []string{"Nginx"},
		Extra:        map[string]any{"cert": "CN=www"},
	}
	ws := ExpandRecord(r, 0, "imp_1", "engine", map[string]any{"engine": "fofa"})
	kinds := map[string]int{}
	var sub, httpW, ipW *AssetWrite
	for i := range ws {
		w := &ws[i]
		kinds[w.Kind]++
		switch w.Kind {
		case "subdomain":
			sub = w
		case "http":
			httpW = w
		case "ip":
			ipW = w
		}
	}
	if kinds["subdomain"] != 1 || kinds["http"] != 1 || kinds["ip"] != 1 {
		t.Fatalf("expansion kinds wrong: %v", kinds)
	}
	if sub.Subdomain.Domain != "www.example.io" || sub.Subdomain.RecordType != "A" ||
		len(sub.Subdomain.RecordValue) != 1 || sub.Subdomain.RecordValue[0] != "203.0.113.10" {
		t.Fatalf("subdomain write wrong: %+v", sub.Subdomain)
	}
	if sub.Subdomain.ICP != "京ICP备1号" {
		t.Fatalf("icp must ride subdomain: %+v", sub.Subdomain)
	}
	if sub.Subdomain.BatchKey != "imp_1" || sub.Subdomain.SourceType != "engine" || sub.Subdomain.SourceDetail["engine"] != "fofa" {
		t.Fatalf("subdomain provenance: %+v", sub.Subdomain)
	}
	if httpW.HTTP.URL != "https://www.example.io/" || httpW.HTTP.StatusCode == nil || *httpW.HTTP.StatusCode != 200 ||
		httpW.HTTP.PageTitle != "Home" || len(httpW.HTTP.Technologies) != 1 {
		t.Fatalf("http write wrong: %+v", httpW.HTTP)
	}
	if httpW.HTTP.OS != "Linux" {
		t.Fatalf("os must ride service: %+v", httpW.HTTP)
	}
	if httpW.HTTP.Extra["cert"] != "CN=www" {
		t.Fatalf("extra must ride service: %+v", httpW.HTTP.Extra)
	}
	if ipW.IPReq.IP != "203.0.113.10" || ipW.IPReq.Country != "中国" || ipW.IPReq.City != "杭州" ||
		ipW.IPReq.ASN != "AS4134" || ipW.IPReq.Org != "CHINANET" {
		t.Fatalf("ip geo wrong: %+v", ipW.IPReq)
	}
}

// TestExpandRecordDomainOnly: no IP → no ip write, geo fields not fabricated.
func TestExpandRecordDomainOnly(t *testing.T) {
	r := EngineRecord{
		Engine: "fofa", Protocol: "https", Domain: "example.io",
		Country: "中国", ASN: "AS4134", Org: "X",
	}
	ws := ExpandRecord(r, 0, "b", "engine", nil)
	for _, w := range ws {
		if w.Kind == "ip" {
			t.Fatalf("no-ip record must not emit ip write: %+v", ws)
		}
		if w.Kind == "subdomain" && w.Subdomain.Country != "中国" {
			t.Fatalf("geo must still ride the domain row when no ip: %+v", w.Subdomain)
		}
	}
	// apex domain: root_domain row instead of a subdomain row
	foundRoot, foundSub := false, false
	for _, w := range ws {
		if w.Kind == "root_domain" {
			foundRoot = true
		}
		if w.Kind == "subdomain" {
			foundSub = true
		}
	}
	if !foundRoot || foundSub {
		t.Fatalf("apex domain must map to root_domain only: %+v", ws)
	}
}

func TestExpandRecordOtherService(t *testing.T) {
	r := EngineRecord{Engine: "shodan", IP: "192.0.2.31", Port: 22, Protocol: "tcp",
		Banner: "SSH-2.0", OS: "Linux"}
	ws := ExpandRecord(r, 0, "b", "engine", nil)
	kinds := map[string]int{}
	for _, w := range ws {
		kinds[w.Kind]++
		if w.Kind == "other" {
			if w.Other.Port != 22 || w.Other.ServiceName != "tcp" || w.Other.Banner != "SSH-2.0" || w.Other.OS != "Linux" {
				t.Fatalf("other write wrong: %+v", w.Other)
			}
		}
	}
	if kinds["other"] != 1 || kinds["ip"] != 1 {
		t.Fatalf("kinds: %v", kinds)
	}
}

func TestSimpleQuery(t *testing.T) {
	for engine, dom := range map[string]string{
		"fofa": `domain="example.com"`, "hunter": `domain.suffix="example.com"`,
		"quake": `domain:"example.com"`, "shodan": "hostname:example.com",
	} {
		got, err := SimpleQuery(engine, "example.com")
		if err != nil || got != dom {
			t.Fatalf("%s domain: %q %v", engine, got, err)
		}
	}
	for engine, want := range map[string]string{
		"fofa": `ip="1.2.3.4"`, "hunter": `ip="1.2.3.4"`,
		"quake": `ip:"1.2.3.4"`, "shodan": "ip:1.2.3.4",
	} {
		got, err := SimpleQuery(engine, "1.2.3.4")
		if err != nil || got != want {
			t.Fatalf("%s ip: %q %v", engine, got, err)
		}
	}
	if _, err := SimpleQuery("fofa", "not a target!!"); err == nil {
		t.Fatal("invalid target must error")
	}
	if _, err := SimpleQuery("nosuch", "example.com"); err == nil {
		t.Fatal("unknown engine must error")
	}
}
