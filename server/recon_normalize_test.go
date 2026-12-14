package server

import (
	"strings"
	"testing"
)

// reconRowN 造 n 行 dir-enum 命中行。
func reconRowN(n int) []any {
	rows := make([]any, 0, n)
	for i := 0; i < n; i++ {
		rows = append(rows, map[string]any{"path": "p" + string(rune('a'+i%26)), "status": 200.0})
	}
	return rows
}

func TestNormalizeReconDirEnum(t *testing.T) {
	target, root, summary, ok := normalizeRecon("pentest.scan.dir-enum",
		map[string]any{"target_url": "http://www.example.com:8080/"},
		map[string]any{"rows": reconRowN(1000), "wildcard": true, "total": 1000.0, "notes": []any{"备注"}},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "http://www.example.com:8080" {
		t.Fatalf("target=%q, want 去尾斜杠", target)
	}
	if root != "example.com" {
		t.Fatalf("rootDomain=%q, want eTLD+1", root)
	}
	rows, _ := summary["rows"].([]any)
	if len(rows) != 500 {
		t.Fatalf("rows cap=500, got %d", len(rows))
	}
	if summary["total"] != 1000.0 || summary["wildcard"] != true {
		t.Fatalf("summary 标量丢失: %+v", summary)
	}
}

func TestNormalizeReconParamDiscover(t *testing.T) {
	rows := make([]any, 0, 600)
	for i := 0; i < 600; i++ {
		rows = append(rows, map[string]any{
			"param": "p", "confidence": "high", "status": 200.0,
			"evidence": "reflected", "secret_header": "cookie=1",
		})
	}
	target, root, summary, ok := normalizeRecon("pentest.scan.param-discover",
		map[string]any{"target_url": "http://www.example.com/api/users/"},
		map[string]any{
			"rows": rows, "baseline": map[string]any{"status": 200.0, "stable": true},
			"placement": "query", "tested": 600.0, "total": 650.0, "notes": []any{"基线不稳定"},
		},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "http://www.example.com/api/users" || root != "example.com" {
		t.Fatalf("target=%q root=%q", target, root)
	}
	slim, _ := summary["rows"].([]any)
	if len(slim) != 500 {
		t.Fatalf("rows cap = %d", len(slim))
	}
	row, _ := slim[0].(map[string]any)
	if row["param"] != "p" || row["confidence"] != "high" || row["evidence"] != "reflected" {
		t.Fatalf("slim row = %+v", row)
	}
	if _, leaked := row["secret_header"]; leaked {
		t.Fatalf("slim row leaked extra fields: %+v", row)
	}
	if summary["placement"] != "query" || summary["tested"] != 600.0 || summary["total"] != 650.0 {
		t.Fatalf("summary = %+v", summary)
	}
	if _, hasBaseline := summary["baseline"]; !hasBaseline {
		t.Fatalf("baseline missing: %+v", summary)
	}
	if _, _, _, ok := normalizeRecon("pentest.scan.param-discover", map[string]any{}, nil); ok {
		t.Fatal("missing target accepted")
	}
}

func TestNormalizeReconPortScan(t *testing.T) {
	ports := make([]any, 0, 600)
	for i := 0; i < 600; i++ {
		ports = append(ports, map[string]any{"target": "192.168.1.1", "port": float64(i + 1), "line": "/tcp open"})
	}
	target, root, summary, ok := normalizeRecon("pentest.scan.port-scan",
		map[string]any{"target": "192.168.1.0/24"},
		map[string]any{"ports": ports, "total": 600.0},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "192.168.1.0/24" || root != "" {
		t.Fatalf("CIDR target=%q root=%q, want 原样/空", target, root)
	}
	got, _ := summary["ports"].([]any)
	if len(got) != 500 {
		t.Fatalf("ports cap=500, got %d", len(got))
	}
	if summary["total"] != 600.0 {
		t.Fatalf("total 丢失: %+v", summary)
	}
}

func TestNormalizeReconWebFingerprint(t *testing.T) {
	cms := make([]any, 0, 150)
	for i := 0; i < 150; i++ {
		cms = append(cms, map[string]any{
			"cms_id": "cms" + string(rune('a'+i%26)), "name": "CMS", "confidence": 0.9,
			"source": "builtin", "matches": []any{}, "matched_fingerprints": []any{},
			"vulnerabilities": []any{},
		})
	}
	target, root, summary, ok := normalizeRecon("pentest.scan.web-fingerprint",
		map[string]any{"target_url": "https://app.example.com/login"},
		map[string]any{"detected_cms": cms, "threshold": 0.6},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "https://app.example.com/login" || root != "example.com" {
		t.Fatalf("target=%q root=%q", target, root)
	}
	got, _ := summary["detected_cms"].([]any)
	if len(got) != 100 {
		t.Fatalf("detected_cms cap=100, got %d", len(got))
	}
	first := got[0].(map[string]any)
	for _, k := range []string{"cms_id", "name", "confidence", "source"} {
		if _, has := first[k]; !has {
			t.Fatalf("detected_cms 元素缺 %s: %+v", k, first)
		}
	}
	if _, has := summary["threshold"]; !has {
		t.Fatalf("threshold 丢失: %+v", summary)
	}
}

func TestNormalizeReconSubdomainEnum(t *testing.T) {
	rows := make([]any, 0, 520)
	for i := 0; i < 520; i++ {
		rows = append(rows, map[string]any{
			"subdomain": "s" + string(rune('a'+i%26)) + ".example.com", "ip": "1.2.3.4",
			"alive": true, "title": "t", "port": 80.0, "status": 200.0, "cdn": false,
			"addr": "x", "isp": "y", "module": "z", "source": "brute",
		})
	}
	target, root, summary, ok := normalizeRecon("pentest.scan.subdomain-enum",
		map[string]any{"target": "example.com"},
		map[string]any{"rows": rows, "offline": false, "total_rows": 520.0},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "example.com" || root != "example.com" {
		t.Fatalf("target=%q root=%q", target, root)
	}
	got, _ := summary["rows"].([]any)
	if len(got) != 500 {
		t.Fatalf("rows cap=500, got %d", len(got))
	}
	first := got[0].(map[string]any)
	for _, k := range []string{"subdomain", "ip", "alive", "title"} {
		if _, has := first[k]; !has {
			t.Fatalf("rows 元素缺 %s: %+v", k, first)
		}
	}
	if summary["offline"] != false || summary["total_rows"] != 520.0 {
		t.Fatalf("标量丢失: %+v", summary)
	}
}

func TestNormalizeReconJsfinder(t *testing.T) {
	// target_url 优先。
	target, _, _, ok := normalizeRecon("pentest.scan.jsfinder",
		map[string]any{"target_url": "http://a.example.com/", "url_text": "http://ignored.example.com"},
		map[string]any{"urls": reconRowN(600), "subdomains": reconRowN(120), "total": 600.0},
	)
	if !ok || target != "http://a.example.com" {
		t.Fatalf("target_url 优先失败: ok=%v target=%q", ok, target)
	}
	// target_url 空 → url_text 首行。
	target, root, summary, ok := normalizeRecon("pentest.scan.jsfinder",
		map[string]any{"target_url": "", "url_text": "http://x.example.com/page\nhttp://y.example.com"},
		map[string]any{"urls": reconRowN(3), "subdomains": reconRowN(2), "total": 3.0},
	)
	if !ok || target != "http://x.example.com/page" || root != "example.com" {
		t.Fatalf("url_text 首行失败: ok=%v target=%q root=%q", ok, target, root)
	}
	urls, _ := summary["urls"].([]any)
	subs, _ := summary["subdomains"].([]any)
	if len(urls) != 3 || len(subs) != 2 {
		t.Fatalf("urls/subdomains 丢失: %d/%d", len(urls), len(subs))
	}
}

func TestNormalizeReconHTTPHeaders(t *testing.T) {
	target, root, summary, ok := normalizeRecon("web.http_headers",
		map[string]any{"url": "http://1.2.3.4:8080/x"},
		map[string]any{
			"url": "http://1.2.3.4:8080/x", "status_code": 200.0, "status": "200 OK",
			"headers": map[string]any{
				"Server": "nginx", "Content-Type": "text/html",
				"Set-Cookie": "secret=1", "X-Custom": "drop-me",
			},
		},
	)
	if !ok {
		t.Fatal("want ok")
	}
	if target != "http://1.2.3.4:8080/x" || root != "" {
		t.Fatalf("target=%q root=%q, want 原样/空(IP)", target, root)
	}
	if summary["status_code"] != 200.0 {
		t.Fatalf("status_code 丢失: %+v", summary)
	}
	headers, _ := summary["headers"].(map[string]any)
	if headers["Server"] != "nginx" || headers["Content-Type"] != "text/html" {
		t.Fatalf("保留头丢失: %+v", headers)
	}
	if _, has := headers["X-Custom"]; has {
		t.Fatalf("非关键头应被丢弃: %+v", headers)
	}
	if _, has := headers["Set-Cookie"]; has {
		t.Fatalf("Set-Cookie 含凭据不得入摘要: %+v", headers)
	}
}

func TestNormalizeReconRejects(t *testing.T) {
	// 缺 target。
	if _, _, _, ok := normalizeRecon("pentest.scan.dir-enum", map[string]any{}, map[string]any{}); ok {
		t.Fatal("缺 target_url 应 ok=false")
	}
	// 非白名单工具。
	if _, _, _, ok := normalizeRecon("web.sqlmap", map[string]any{"url": "http://x/"}, map[string]any{}); ok {
		t.Fatal("非白名单工具应 ok=false")
	}
	// target_url 非法 URL（无协议）仍原样接受——归一化不做硬校验,缺值才拒。
	target, _, _, ok := normalizeRecon("pentest.scan.dir-enum", map[string]any{"target_url": "  "}, map[string]any{})
	if ok || strings.TrimSpace(target) != "" {
		t.Fatalf("纯空白 target 应 ok=false: ok=%v target=%q", ok, target)
	}
}
