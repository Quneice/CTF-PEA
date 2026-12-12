package server

import (
	"log"
	"net"
	neturl "net/url"
	"strconv"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// Recon results feed TWO stores:
//   - recon_records (the workbench history), and
//   - the global asset library.
//
// The AI sometimes finishes a recon conversation with a written report but
// forgets insert_assets, so the asset library misses everything until the user
// asks again. This file is the deterministic backstop: every successful
// whitelisted-sidecar job materializes its IPs/domains/ports/HTTP services/
// endpoints into the asset library during the regular recon sync. insert_assets
// from the agent remains useful for discoveries made outside these tools, and
// both paths are idempotent upserts.

// ingestReconAssets materializes one normalized recon job into assets. Errors
// are logged per batch and never fail the recon_records sync.
func (s *Server) ingestReconAssets(toolID, target string, summary map[string]any) {
	if s == nil || s.m == nil {
		return
	}
	as := s.m.Assets()
	if as == nil {
		return
	}
	switch toolID {
	case "pentest.scan.port-scan":
		ingestPortScan(as, target, summary)
	case "pentest.scan.dir-enum":
		ingestDirEnum(as, target, summary)
	case "pentest.scan.web-fingerprint":
		ingestWebFingerprint(as, target, summary)
	case "pentest.scan.subdomain-enum":
		ingestSubdomainEnum(as, summary)
	case "pentest.scan.jsfinder":
		ingestJSFinder(as, summary)
	case "web.http_headers":
		ingestHTTPHeaders(as, target, summary)
	}
}

// reconHostPrivate reports whether any host identity is a private/loopback/
// link-local IP, so sidecar-discovered internal targets are tagged internal even
// when the job carries no segment/pivot metadata.
func reconHostPrivate(hosts ...string) bool {
	for _, h := range hosts {
		h = reconHostOnly(h)
		ip := net.ParseIP(h)
		if ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast()) {
			return true
		}
	}
	return false
}

func markInternalIfPrivate(as *db.AssetStore, id int64, hosts ...string) {
	if id <= 0 || !reconHostPrivate(hosts...) {
		return
	}
	if err := as.Network().SetAssetNetworkPosition(id, "internal"); err != nil {
		log.Printf("[recon-ingest] mark internal asset %d: %v", id, err)
	}
}

func reconRowMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func reconIntValue(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(x))
		return n
	}
	return 0
}

// reconHostOnly strips a scheme/port/path and a CIDR suffix, leaving the host.
func reconHostOnly(raw string) string {
	s := strings.TrimSpace(raw)
	if strings.Contains(s, "://") {
		if u, err := neturl.Parse(s); err == nil {
			s = u.Hostname()
		}
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	if i := strings.IndexByte(s, '/'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSuffix(strings.TrimSpace(s), ".")
}

// parsePortScanLine extracts the service word and optional HTTP scheme from a
// fscan-style line: `[*] 1.2.3.4:22 ssh [Product:...]` or
// `[*] http://1.2.3.4:8080 http [Product:...]`.
func parsePortScanLine(line string) (scheme, service string) {
	line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "[*]"))
	fields := strings.Fields(line)
	if len(fields) < 1 {
		return "", ""
	}
	if len(fields) >= 2 {
		service = strings.ToLower(fields[1])
	}
	switch {
	case strings.HasPrefix(strings.ToLower(fields[0]), "https://"):
		scheme = "https"
	case strings.HasPrefix(strings.ToLower(fields[0]), "http://"):
		scheme = "http"
	}
	return scheme, service
}

func ingestPortScan(as *db.AssetStore, fallbackTarget string, summary map[string]any) {
	rows, _ := summary["ports"].([]any)
	portsByHost := map[string][]db.PortService{}
	type svcRow struct {
		host   string
		ip     string
		port   int
		scheme string
		svc    string
	}
	var svcRows []svcRow

	for _, raw := range rows {
		row := reconRowMap(raw)
		if row == nil {
			continue
		}
		host := reconHostOnly(reconStr(row["target"]))
		if host == "" {
			host = reconHostOnly(fallbackTarget)
		}
		port := reconIntValue(row["port"])
		if host == "" || port <= 0 || port > 65535 {
			continue
		}
		scheme, svc := parsePortScanLine(reconStr(row["line"]))
		if ip := net.ParseIP(host); ip != nil {
			portsByHost[host] = appendUniquePort(portsByHost[host], db.PortService{Port: port, Service: svc})
			svcRows = append(svcRows, svcRow{host: host, ip: host, port: port, scheme: scheme, svc: svc})
			continue
		}
		svcRows = append(svcRows, svcRow{host: host, port: port, scheme: scheme, svc: svc})
	}

	for host, ports := range portsByHost {
		id, err := as.UpsertIP(db.UpsertIPReq{IP: host, OpenPorts: ports})
		if err != nil {
			log.Printf("[recon-ingest] port-scan ip %s: %v", host, err)
			continue
		}
		markInternalIfPrivate(as, id, host)
	}
	for _, r := range svcRows {
		scheme := r.scheme
		if scheme == "" && (r.svc == "http" || r.svc == "https") {
			scheme = r.svc
		}
		switch {
		case scheme == "http" || scheme == "https":
			url := scheme + "://" + net.JoinHostPort(r.host, strconv.Itoa(r.port))
			id, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: url, IP: r.ip})
			if err != nil {
				log.Printf("[recon-ingest] port-scan http %s: %v", url, err)
				continue
			}
			markInternalIfPrivate(as, id, r.host, r.ip)
		case r.svc != "":
			req := db.UpsertOtherServiceReq{Port: r.port, ServiceName: r.svc}
			if r.ip != "" {
				req.IP = r.ip
			} else {
				req.Domain = r.host
			}
			id, err := as.UpsertOtherService(req)
			if err != nil {
				log.Printf("[recon-ingest] port-scan %s:%d/%s: %v", r.host, r.port, r.svc, err)
				continue
			}
			markInternalIfPrivate(as, id, r.host, r.ip)
		}
	}
}

func appendUniquePort(list []db.PortService, p db.PortService) []db.PortService {
	for _, it := range list {
		if it.Port == p.Port {
			return list
		}
	}
	return append(list, p)
}

func ingestDirEnum(as *db.AssetStore, target string, summary map[string]any) {
	if wildcard, _ := summary["wildcard"].(bool); wildcard {
		// 全路径 200 的通配噪声不能当真实接口入库。
		return
	}
	base := strings.TrimSuffix(strings.TrimSpace(target), "/")
	if base == "" || !strings.Contains(base, "://") {
		return
	}
	rows, _ := summary["rows"].([]any)
	for _, raw := range rows {
		row := reconRowMap(raw)
		if row == nil {
			continue
		}
		path := strings.TrimSpace(reconStr(row["path"]))
		if path == "" {
			continue
		}
		if !strings.HasPrefix(path, "/") {
			path = "/" + path
		}
		u := base + path
		if parsed, err := neturl.Parse(u); err != nil || parsed.Host == "" {
			continue
		}
		id, err := as.UpsertEndpoint(db.UpsertEndpointReq{URL: u, Method: "GET"})
		if err != nil {
			log.Printf("[recon-ingest] dir-enum %s: %v", u, err)
			continue
		}
		markInternalIfPrivate(as, id, base)
	}
}

func ingestWebFingerprint(as *db.AssetStore, target string, summary map[string]any) {
	target = strings.TrimSpace(target)
	if target == "" || !strings.Contains(target, "://") {
		return
	}
	var techs []string
	if arr, ok := summary["detected_cms"].([]any); ok {
		for _, raw := range arr {
			m := reconRowMap(raw)
			if m == nil {
				continue
			}
			if name := strings.TrimSpace(reconStr(m["name"])); name != "" {
				techs = append(techs, name)
			}
		}
	}
	id, err := as.UpsertHTTPService(db.UpsertHTTPServiceReq{URL: target, Technologies: techs})
	if err != nil {
		log.Printf("[recon-ingest] web-fingerprint %s: %v", target, err)
		return
	}
	markInternalIfPrivate(as, id, target)
}

func ingestSubdomainEnum(as *db.AssetStore, summary map[string]any) {
	rows, _ := summary["rows"].([]any)
	for _, raw := range rows {
		row := reconRowMap(raw)
		if row == nil {
			continue
		}
		sub := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(reconStr(row["subdomain"]))), ".")
		if sub == "" {
			continue
		}
		req := db.UpsertSubdomainReq{Domain: sub}
		if ip := strings.TrimSpace(reconStr(row["ip"])); ip != "" && net.ParseIP(ip) != nil {
			req.RecordType = "A"
			req.RecordValue = []string{ip}
		}
		if _, err := as.UpsertSubdomain(req); err != nil {
			log.Printf("[recon-ingest] subdomain %s: %v", sub, err)
		}
	}
}

func ingestJSFinder(as *db.AssetStore, summary map[string]any) {
	if urls, ok := summary["urls"].([]any); ok {
		for _, raw := range urls {
			u := strings.TrimSpace(reconStr(raw))
			parsed, err := neturl.Parse(u)
			if err != nil || parsed.Host == "" || !strings.Contains(u, "://") {
				continue
			}
			id, err := as.UpsertEndpoint(db.UpsertEndpointReq{URL: u, Method: "GET"})
			if err != nil {
				log.Printf("[recon-ingest] jsfinder %s: %v", u, err)
				continue
			}
			markInternalIfPrivate(as, id, u)
		}
	}
	if subs, ok := summary["subdomains"].([]any); ok {
		for _, raw := range subs {
			sub := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(reconStr(raw))), ".")
			if sub == "" {
				continue
			}
			if _, err := as.UpsertSubdomain(db.UpsertSubdomainReq{Domain: sub}); err != nil {
				log.Printf("[recon-ingest] jsfinder subdomain %s: %v", sub, err)
			}
		}
	}
}

func ingestHTTPHeaders(as *db.AssetStore, target string, summary map[string]any) {
	target = strings.TrimSpace(target)
	if target == "" || !strings.Contains(target, "://") {
		return
	}
	req := db.UpsertHTTPServiceReq{URL: target}
	if code := reconIntValue(summary["status_code"]); code > 0 {
		req.StatusCode = &code
	}
	id, err := as.UpsertHTTPService(req)
	if err != nil {
		log.Printf("[recon-ingest] http-headers %s: %v", target, err)
		return
	}
	markInternalIfPrivate(as, id, target)
}
