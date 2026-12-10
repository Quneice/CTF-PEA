package db

import (
	"net"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// TaskScopeChecker is the hard authorization boundary used at the tool execution
// layer. It is independent from intercept rules: disabling those rules must not
// widen the task's network scope.
//
// Only explicit network scope is enforced (root_domain/subdomain/ip/cidr, or a
// company's scoped domains/nets). Tasks with no such scope are not artificially
// blocked — keyword/ICP-only tasks keep working.
//
// The checker refreshes lazily with a short TTL so assets newly auto-scoped by
// insert_assets become usable without rebuilding the agent's tool set, while the
// common case stays a lock+slice scan with no DB query.
type TaskScopeChecker struct {
	db     *DB
	taskID int64
	ttl    time.Duration

	mu      sync.Mutex
	loaded  time.Time
	domains []string
	nets    []*net.IPNet
	enforce bool
}

// ScopeChecker returns a lazily-loaded checker for one task.
func (s *AssetStore) ScopeChecker(taskID int64) *TaskScopeChecker {
	return &TaskScopeChecker{db: s.db, taskID: taskID, ttl: 2 * time.Second}
}

// Enforce reports whether this task has any network scope to enforce.
func (c *TaskScopeChecker) Enforce() bool {
	if c == nil || c.db == nil || c.taskID <= 0 {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.staleLocked() {
		_ = c.refreshLocked()
	}
	return c.enforce
}

// Check reports whether target (URL, host:port, bare domain, IP, or CIDR) is
// inside the task's scope. Loopback/link-local/unspecified addresses are always
// allowed: they are local tooling (sidecar, recording proxy), not target access.
func (c *TaskScopeChecker) Check(target string) (bool, string) {
	target = strings.TrimSpace(target)
	if target == "" {
		return true, ""
	}
	if c == nil || c.db == nil || c.taskID <= 0 {
		return true, ""
	}
	c.mu.Lock()
	if c.staleLocked() {
		_ = c.refreshLocked()
	}
	enforce := c.enforce
	domains := append([]string(nil), c.domains...)
	nets := append([]*net.IPNet(nil), c.nets...)
	c.mu.Unlock()
	if !enforce {
		return true, ""
	}

	host, ip, targetNet := parseScopeTarget(target)
	if host == "" && ip == nil && targetNet == nil {
		return false, "目标 " + target + " 不在任务 scope 内"
	}
	if ip != nil && isLocalIP(ip) {
		return true, ""
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true, ""
	}
	if targetNet != nil {
		ones, bits := targetNet.Mask.Size()
		for _, scope := range nets {
			sones, sbits := scope.Mask.Size()
			if bits == sbits && sones <= ones && scope.Contains(targetNet.IP) {
				return true, ""
			}
		}
		return false, "目标网段 " + target + " 超出任务 scope"
	}
	if ip != nil {
		for _, scope := range nets {
			if scope.Contains(ip) {
				return true, ""
			}
		}
		return false, "目标 IP " + target + " 不在任务 scope 内"
	}
	for _, d := range domains {
		if host == d || strings.HasSuffix(host, "."+d) {
			return true, ""
		}
	}
	return false, "目标 " + target + " 不在任务 scope 内"
}

func (c *TaskScopeChecker) staleLocked() bool {
	return c.loaded.IsZero() || time.Since(c.loaded) > c.ttl
}

func (c *TaskScopeChecker) refreshLocked() error {
	scopes, err := c.db.Assets().ListTaskScope(c.taskID)
	if err != nil {
		return err
	}
	domains := map[string]bool{}
	nets := map[string]*net.IPNet{}
	addDomain := func(raw string) {
		if d := DomainKey(stripHostPort(raw)); d != "" && net.ParseIP(d) == nil {
			domains[d] = true
		}
	}
	addNet := func(raw string) {
		if n := parseScopeNet(raw); n != nil {
			nets[n.String()] = n
		}
	}
	var companyIDs []int64
	for _, sc := range scopes {
		switch sc.Kind {
		case "root_domain", "subdomain":
			addDomain(sc.Domain)
		case "ip", "cidr":
			addNet(sc.Net)
		case "company":
			if sc.CompanyID != nil && *sc.CompanyID > 0 {
				companyIDs = append(companyIDs, *sc.CompanyID)
			}
		}
	}
	if len(companyIDs) > 0 {
		placeholders := make([]string, len(companyIDs))
		args := make([]any, len(companyIDs))
		for i, id := range companyIDs {
			placeholders[i] = "?"
			args[i] = id
		}
		in := "(" + strings.Join(placeholders, ",") + ")"
		if rows, err := c.db.Query(`SELECT COALESCE(domain,''), COALESCE(CAST(net AS TEXT),'')
FROM company_scope WHERE company_id IN `+in, args...); err == nil {
			for rows.Next() {
				var domain, n string
				if rows.Scan(&domain, &n) == nil {
					if domain != "" {
						addDomain(domain)
					}
					if n != "" {
						addNet(n)
					}
				}
			}
			rows.Close()
		}
		if rows, err := c.db.Query(`SELECT COALESCE(domain,''), COALESCE(root_domain,''), COALESCE(ip,''), COALESCE(url,'')
FROM assets WHERE company_id IN `+in, args...); err == nil {
			for rows.Next() {
				var domain, root, ip, rawURL string
				if rows.Scan(&domain, &root, &ip, &rawURL) == nil {
					addDomain(domain)
					addDomain(root)
					addNet(ip)
					if h := endpointHost(rawURL); h != "" {
						addDomain(h)
					}
				}
			}
			rows.Close()
		}
	}
	c.domains = c.domains[:0]
	for d := range domains {
		c.domains = append(c.domains, d)
	}
	sort.Strings(c.domains)
	c.nets = c.nets[:0]
	for _, n := range nets {
		c.nets = append(c.nets, n)
	}
	c.enforce = len(c.domains) > 0 || len(c.nets) > 0
	c.loaded = time.Now()
	return nil
}

func parseScopeTarget(target string) (host string, ip net.IP, ipnet *net.IPNet) {
	t := strings.TrimSpace(target)
	if strings.Contains(t, "://") {
		if u, err := url.Parse(t); err == nil && u.Hostname() != "" {
			t = u.Hostname()
		}
	} else {
		t = stripHostPort(t)
	}
	if _, n, err := net.ParseCIDR(t); err == nil {
		return "", nil, &net.IPNet{IP: n.IP.Mask(n.Mask), Mask: n.Mask}
	}
	if p := net.ParseIP(t); p != nil {
		return t, p, nil
	}
	return strings.TrimSuffix(t, "."), nil, nil
}

func parseScopeNet(raw string) *net.IPNet {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	if _, n, err := net.ParseCIDR(raw); err == nil {
		return &net.IPNet{IP: n.IP.Mask(n.Mask), Mask: n.Mask}
	}
	if p := net.ParseIP(raw); p != nil {
		if p.To4() != nil {
			return &net.IPNet{IP: p.To4(), Mask: net.CIDRMask(32, 32)}
		}
		return &net.IPNet{IP: p, Mask: net.CIDRMask(128, 128)}
	}
	return nil
}

func endpointHost(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if u, err := url.Parse(raw); err == nil && u.Hostname() != "" {
		return u.Hostname()
	}
	return ""
}

func isLocalIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()
}
