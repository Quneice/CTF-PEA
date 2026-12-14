// recon_normalize.go —— sidecar 侦察 job 的归一化提取。
// 把 6 个白名单工具的 params/data（JobView 字段名以 internal/pentesttools 实现
// 为准）提取为 recon_records 需要的 target/rootDomain/summary，行数设上限防大
// 字典命中把记录撑爆。敏感头（Cookie 等）不进 summary。
package server

import (
	"net"
	"net/url"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// reconToolIDs 是会入 recon_records 的工具白名单（手动 + AI 跑的都同步）。
var reconToolIDs = map[string]bool{
	"pentest.scan.dir-enum":        true,
	"pentest.scan.param-discover":  true,
	"pentest.scan.port-scan":       true,
	"pentest.scan.web-fingerprint": true,
	"pentest.scan.subdomain-enum":  true,
	"pentest.scan.jsfinder":        true,
	"web.http_headers":             true,
}

// reconCaps 各工具 summary 列表上限。
const (
	reconCapRows    = 500
	reconCapCMS     = 100
	reconCapSubs    = 100
	reconStdoutTail = 8 * 1024
)

// normalizeRecon 从 sidecar JobView 的 params/data 提取归一化记录。
// ok=false 表示该 job 跳过（缺 target 或非白名单工具）。
func normalizeRecon(toolID string, params, data map[string]any) (target, rootDomain string, summary map[string]any, ok bool) {
	if !reconToolIDs[toolID] {
		return "", "", nil, false
	}
	switch toolID {
	case "pentest.scan.dir-enum":
		raw := reconStr(params["target_url"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		target = reconTrimTarget(raw)
		return target, reconURLRoot(target), map[string]any{
			"rows":     slimRows(data["rows"], reconCapRows, "path", "status", "note", "tags"),
			"total":    data["total"],
			"wildcard": data["wildcard"],
		}, true
	case "pentest.scan.param-discover":
		raw := reconStr(params["target_url"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		target = reconTrimTarget(raw)
		return target, reconURLRoot(target), map[string]any{
			"rows":      slimRows(data["rows"], reconCapRows, "param", "confidence", "status", "length_delta", "reflected", "evidence"),
			"baseline":  data["baseline"],
			"placement": data["placement"],
			"tested":    data["tested"],
			"total":     data["total"],
			"notes":     capRows(data["notes"], 50),
		}, true
	case "pentest.scan.port-scan":
		raw := reconStr(params["target"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		return raw, domainRootOrEmpty(raw), map[string]any{
			"ports": slimRows(data["ports"], reconCapRows, "target", "port", "line"),
			"total": data["total"],
		}, true
	case "pentest.scan.web-fingerprint":
		raw := reconStr(params["target_url"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		return raw, reconURLRoot(raw), map[string]any{
			"detected_cms": slimRows(data["detected_cms"], reconCapCMS, "cms_id", "name", "confidence", "source"),
			"threshold":    data["threshold"],
		}, true
	case "pentest.scan.subdomain-enum":
		raw := reconStr(params["target"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		return raw, domainRootOrEmpty(raw), map[string]any{
			"rows":       slimRows(data["rows"], reconCapRows, "subdomain", "ip", "alive", "title"),
			"offline":    data["offline"],
			"total_rows": data["total_rows"],
		}, true
	case "pentest.scan.jsfinder":
		raw := reconStr(params["target_url"])
		if strings.TrimSpace(raw) == "" {
			raw = strings.SplitN(reconStr(params["url_text"]), "\n", 2)[0]
		}
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		target = reconTrimTarget(raw)
		return target, reconURLRoot(target), map[string]any{
			"urls":       capRows(data["urls"], reconCapRows),
			"subdomains": capRows(data["subdomains"], reconCapSubs),
			"total":      data["total"],
		}, true
	case "web.http_headers":
		raw := reconStr(params["url"])
		if strings.TrimSpace(raw) == "" {
			return "", "", nil, false
		}
		return raw, reconURLRoot(raw), map[string]any{
			"status_code": data["status_code"],
			"headers":     reconHeaderSubset(data["headers"]),
		}, true
	}
	return "", "", nil, false
}

func reconStr(v any) string {
	s, _ := v.(string)
	return s
}

// reconTrimTarget 去首尾空白与单个尾斜杠，目标 URL 视图更整洁。
func reconTrimTarget(s string) string {
	return strings.TrimSuffix(strings.TrimSpace(s), "/")
}

// reconURLRoot 从 URL 提取 eTLD+1；解析失败或 host 是 IP 时返回空。
func reconURLRoot(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	return domainRootOrEmpty(u.Hostname())
}

// domainRootOrEmpty 对域名返回 eTLD+1；IP/CIDR/含路径的串返回空。
func domainRootOrEmpty(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || strings.Contains(s, "/") || net.ParseIP(s) != nil {
		return ""
	}
	root, _ := db.RootDomain(s)
	return root
}

// capRows 把 []any 截到前 n 个；类型不符返回 nil。
func capRows(v any, n int) []any {
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	if len(arr) > n {
		return arr[:n]
	}
	return arr
}

// slimRows 截断并只保留白名单键，缩小入库体积。
func slimRows(v any, n int, keys ...string) []any {
	arr := capRows(v, n)
	if arr == nil || len(keys) == 0 {
		return arr
	}
	out := make([]any, 0, len(arr))
	for _, e := range arr {
		m, ok := e.(map[string]any)
		if !ok {
			out = append(out, e)
			continue
		}
		sm := make(map[string]any, len(keys))
		for _, k := range keys {
			if val, has := m[k]; has {
				sm[k] = val
			}
		}
		out = append(out, sm)
	}
	return out
}

// reconHeaderAllow 只保留标识类响应头；Cookie 类凭据头明确不入 summary。
var reconHeaderAllow = map[string]bool{
	"server":          true,
	"x-powered-by":    true,
	"content-type":    true,
	"location":        true,
	"via":             true,
	"x-frame-options": true,
}

func reconHeaderSubset(v any) map[string]any {
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, val := range m {
		if reconHeaderAllow[strings.ToLower(k)] {
			out[k] = val
		}
	}
	return out
}
