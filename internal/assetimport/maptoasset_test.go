package assetimport

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestExpandRecordThreadsExplicitCompany:指定公司时 companyID 必须落进
// 全部展开写入(导入指定公司语义,缺一不可)。
func TestExpandRecordThreadsExplicitCompany(t *testing.T) {
	r := EngineRecord{
		Engine: "fofa", IP: "203.0.113.10", Port: 80, Protocol: "http",
		Domain: "a.company.example", URL: "http://a.company.example/",
	}
	co := int64(42)
	ws := ExpandRecord(r, 0, "b", "file", nil, &co)
	if len(ws) < 3 {
		t.Fatalf("expected domain+http+ip writes, got %d: %+v", len(ws), ws)
	}
	for _, w := range ws {
		var got *int64
		switch w.Kind {
		case "root_domain":
			got = w.RootDomain.CompanyID
		case "subdomain":
			got = w.Subdomain.CompanyID
		case "http":
			got = w.HTTP.CompanyID
		case "other":
			got = w.Other.CompanyID
		case "ip":
			got = w.IPReq.CompanyID
		default:
			t.Fatalf("unknown kind %s", w.Kind)
		}
		if got == nil || *got != 42 {
			t.Errorf("kind %s company=%v, want 42", w.Kind, got)
		}
	}

	// 不指定公司 → nil 透传(自动归属)
	ws = ExpandRecord(r, 0, "b", "file", nil, nil)
	for _, w := range ws {
		var got *int64
		switch w.Kind {
		case "root_domain":
			got = w.RootDomain.CompanyID
		case "subdomain":
			got = w.Subdomain.CompanyID
		case "http":
			got = w.HTTP.CompanyID
		case "ip":
			got = w.IPReq.CompanyID
		}
		if got != nil {
			t.Errorf("kind %s company=%v, want nil", w.Kind, *got)
		}
	}
}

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
	ws := ExpandRecord(r, 0, "imp_1", "engine", map[string]any{"engine": "fofa"}, nil)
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
	ws := ExpandRecord(r, 0, "b", "engine", nil, nil)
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
	ws := ExpandRecord(r, 0, "b", "engine", nil, nil)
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

// TestNormalizeRecordCaps(计划 Task 8 / 终审 Important#9):Banner 截 2KB、
// extra 单值 2KB、总量 8KB 时从低优先级键丢弃、cert 键保留。
func TestNormalizeRecordCaps(t *testing.T) {
	r := EngineRecord{
		Banner: strings.Repeat("B", 3<<10),
		Extra: map[string]any{
			"cert":     strings.Repeat("C", 100),
			"raw1":     strings.Repeat("a", 3<<10),
			"raw2":     strings.Repeat("b", 3<<10),
			"raw3":     strings.Repeat("c", 3<<10),
			"raw4":     strings.Repeat("d", 3<<10),
			"protocol": "https",
		},
	}
	NormalizeRecord(&r)
	if len(r.Banner) != 2<<10 {
		t.Fatalf("banner must cap at 2KB: %d", len(r.Banner))
	}
	// cert 保留
	if s, _ := r.Extra["cert"].(string); len(s) != 100 {
		t.Fatalf("cert key must survive: %v", r.Extra["cert"])
	}
	// 总量 ≤8KB
	b, _ := json.Marshal(r.Extra)
	if len(b) > 8<<10 {
		t.Fatalf("extra must cap at 8KB serialized: %d", len(b))
	}
	// 单值截 2KB
	if s, _ := r.Extra["raw1"].(string); len(s) > 2<<10 {
		t.Fatalf("single extra value must cap at 2KB: %d", len(s))
	}
	if r.Extra["protocol"] != "https" {
		t.Fatalf("small keys survive: %v", r.Extra["protocol"])
	}
}

// TestExpandRecordShodanHTTPDetection(终审 Important#7):Shodan 的 protocol 是
// transport(tcp),但有 http 探测数据(title/server/status_code)——应识别为
// HTTP 服务行,而非 "tcp" 的 other 行。
func TestExpandRecordShodanHTTPDetection(t *testing.T) {
	r := EngineRecord{
		Engine: "shodan", IP: "192.0.2.30", Port: 8443, Protocol: "tcp",
		URL: "https://edge.example.org:8443/", Title: "Edge Node", Server: "nginx",
		StatusCode: 200,
	}
	ws := ExpandRecord(r, 0, "b", "engine", nil, nil)
	kinds := map[string]int{}
	for _, w := range ws {
		kinds[w.Kind]++
		if w.Kind == "http" {
			if w.HTTP.URL != "https://edge.example.org:8443/" || w.HTTP.StatusCode == nil || *w.HTTP.StatusCode != 200 || w.HTTP.PageTitle != "Edge Node" {
				t.Fatalf("http write wrong: %+v", w.HTTP)
			}
		}
		if w.Kind == "other" {
			t.Fatalf("http-probe record must not land as other service: %+v", ws)
		}
	}
	if kinds["http"] != 1 {
		t.Fatalf("kinds: %v", kinds)
	}
}

// 列里只有 host:port、没有 scheme 的 URL 要补上协议,否则入库校验会整条失败。
func TestExpandRecordAddsSchemeToBareHostURL(t *testing.T) {
	r := EngineRecord{
		Engine: "fofa", IP: "203.0.113.9", Port: 8080, Protocol: "http",
		URL: "203.0.113.9:8080",
	}
	ws := ExpandRecord(r, 0, "b", "file", nil, nil)
	for _, w := range ws {
		if w.Kind == "http" {
			if w.HTTP.URL != "http://203.0.113.9:8080" {
				t.Fatalf("http url = %q", w.HTTP.URL)
			}
			return
		}
	}
	t.Fatalf("no http write in %+v", ws)
}
