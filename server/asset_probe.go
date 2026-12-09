package server

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/httpidentity"
)

// Asset liveness probing. A probe is intentionally shallow: it only answers
// "is this asset reachable right now?" — HTTP(S) for web assets (any response,
// including 401/403/500, counts), TCP for host:port services and IP assets, and
// DNS resolution for domain assets. Results are written back to
// assets.asset_status + extra.probe for manual asset-bookkeeping.
const (
	probeHTTPTimeout = 8 * time.Second
	probeTCPTimeout  = 5 * time.Second
	probeDNSTimeout  = 5 * time.Second
	probePortTimeout = 2 * time.Second
)

var probeHTTPClient = &http.Client{
	Timeout: probeHTTPTimeout,
	Transport: &http.Transport{
		TLSClientConfig:     &tls.Config{InsecureSkipVerify: true}, // pentest targets often use self-signed certs
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: probeHTTPTimeout,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type assetProbeTarget struct {
	Method string // http|tcp|dns
	Target string
	Ports  []int // tcp with multiple candidate ports (IP assets)
}

func assetProbePlan(a *db.Asset) assetProbeTarget {
	if a == nil {
		return assetProbeTarget{}
	}
	switch a.Type {
	case "service":
		if strings.TrimSpace(a.URL) != "" {
			return assetProbeTarget{Method: "http", Target: normalizeProbeURL(a.URL, a.Port)}
		}
		if host := firstNonEmpty(a.Domain, a.IP); host != "" && a.Port != nil {
			return assetProbeTarget{Method: "tcp", Target: net.JoinHostPort(host, strconv.Itoa(*a.Port))}
		}
	case "endpoint":
		if strings.TrimSpace(a.URL) != "" {
			return assetProbeTarget{Method: "http", Target: normalizeProbeURL(a.URL, a.Port)}
		}
	case "root_domain", "subdomain":
		if host := firstNonEmpty(a.Domain, a.RootDomain); host != "" {
			return assetProbeTarget{Method: "dns", Target: host}
		}
	case "app":
		if strings.TrimSpace(a.URL) != "" {
			return assetProbeTarget{Method: "http", Target: normalizeProbeURL(a.URL, a.Port)}
		}
		// App assets often carry a human-readable name ("WeChat"), not a host.
		// Only fall back to DNS when the field actually looks like a domain/IP.
		if host := strings.TrimSpace(a.Domain); host != "" {
			return assetProbeTarget{Method: "dns", Target: host}
		}
		if host := strings.TrimSpace(a.AppName); looksLikeHost(host) {
			return assetProbeTarget{Method: "dns", Target: host}
		}
	case "ip":
		if a.IP != "" {
			return assetProbeTarget{Method: "tcp", Target: a.IP, Ports: assetProbePorts(a)}
		}
	}
	return assetProbeTarget{}
}

// normalizeProbeURL adds a scheme when the stored URL is bare. Port 443 gets
// https; everything else defaults to http. A parse failure returns the raw
// string so the normal request path records a useful error.
func normalizeProbeURL(raw string, port *int) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		scheme := "http"
		if (port != nil && *port == 443) || strings.HasPrefix(raw, "https.") {
			scheme = "https"
		}
		raw = scheme + "://" + raw
	}
	return raw
}

// assetProbePorts returns the asset's known ports, or a small common-port set
// for an IP with no open_ports recorded. Capped so one stale IP can't fan out
// into a large scan.
func assetProbePorts(a *db.Asset) []int {
	var out []int
	for _, p := range a.OpenPorts {
		if len(out) >= 16 {
			break
		}
		switch v := p["port"].(type) {
		case float64:
			out = append(out, int(v))
		case int:
			out = append(out, v)
		case int64:
			out = append(out, int(v))
		case string:
			if n, err := strconv.Atoi(v); err == nil {
				out = append(out, n)
			}
		}
	}
	if len(out) == 0 {
		out = []int{80, 443, 22}
	}
	return out
}

func looksLikeHost(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || strings.ContainsAny(s, " \t\r\n/") {
		return false
	}
	return strings.Contains(s, ".") || net.ParseIP(s) != nil
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

// probeAsset runs one liveness probe and returns the persisted-result shape.
func probeAsset(ctx context.Context, a *db.Asset) db.AssetProbeInfo {
	start := time.Now()
	plan := assetProbePlan(a)
	info := db.AssetProbeInfo{Target: plan.Target, At: time.Now().UTC().Format(time.RFC3339)}
	finish := func(status string) db.AssetProbeInfo {
		info.Status = status
		info.LatencyMS = time.Since(start).Milliseconds()
		return info
	}
	if plan.Method == "" || plan.Target == "" {
		info.Error = "没有可探测的地址（缺少 URL/域名/IP+端口）"
		return finish("offline")
	}

	switch plan.Method {
	case "http":
		return probeHTTP(ctx, plan.Target, &info, finish)
	case "tcp":
		ports := plan.Ports
		if len(ports) == 0 {
			// service: Target is already host:port
			if _, _, err := net.SplitHostPort(plan.Target); err == nil {
				info.Method = "tcp"
				if err := dialProbe(ctx, plan.Target, probeTCPTimeout); err != nil {
					info.Error = trimProbeError(err.Error())
					return finish("offline")
				}
				return finish("alive")
			}
			host := plan.Target
			ports = []int{80, 443, 22}
			plan.Target = host
			info.Target = host
		}
		info.Method = "tcp"
		var lastErr error
		for _, port := range ports {
			if port <= 0 || port > 65535 {
				continue
			}
			addr := net.JoinHostPort(plan.Target, strconv.Itoa(port))
			if err := dialProbe(ctx, addr, probePortTimeout); err != nil {
				lastErr = err
				continue
			}
			info.Target = addr
			return finish("alive")
		}
		if lastErr != nil {
			info.Error = trimProbeError(lastErr.Error())
		} else {
			info.Error = "没有可探测的端口"
		}
		return finish("offline")
	case "dns":
		info.Method = "dns"
		dctx, cancel := context.WithTimeout(ctx, probeDNSTimeout)
		defer cancel()
		addrs, err := net.DefaultResolver.LookupHost(dctx, plan.Target)
		if err != nil || len(addrs) == 0 {
			if err != nil {
				info.Error = trimProbeError(err.Error())
			} else {
				info.Error = "DNS 无解析结果"
			}
			return finish("offline")
		}
		return finish("alive")
	}
	info.Error = "未知探测方式"
	return finish("offline")
}

func probeHTTP(ctx context.Context, rawURL string, info *db.AssetProbeInfo, finish func(string) db.AssetProbeInfo) db.AssetProbeInfo {
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		info.Error = "URL 无效"
		info.Method = "http"
		return finish("offline")
	}
	info.Method = u.Scheme
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		info.Error = trimProbeError(err.Error())
		return finish("offline")
	}
	req.Header.Set("Range", "bytes=0-0")
	httpidentity.Apply(req)
	resp, err := probeHTTPClient.Do(req)
	if err != nil {
		// The web request failed, but a TCP connect still proves the host is up.
		port := u.Port()
		if port == "" {
			if u.Scheme == "https" {
				port = "443"
			} else {
				port = "80"
			}
		}
		addr := net.JoinHostPort(u.Hostname(), port)
		if dialErr := dialProbe(ctx, addr, probeTCPTimeout); dialErr == nil {
			info.Method = "tcp"
			info.Target = addr
			info.Error = "HTTP 探测失败，但 TCP 可达：" + trimProbeError(err.Error())
			return finish("alive")
		}
		info.Error = trimProbeError(err.Error())
		return finish("offline")
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	info.StatusCode = resp.StatusCode
	return finish("alive")
}

func dialProbe(ctx context.Context, addr string, timeout time.Duration) error {
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	return conn.Close()
}

func trimProbeError(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		s = s[:300]
	}
	return s
}

// ---- batch probe job ----

const (
	assetProbeConcurrency  = 16
	assetProbeDefaultLimit = 2000
	assetProbeMaxLimit     = 10000
	assetProbePageSize     = 500
)

type assetProbeRequest struct {
	IDs   []int64 `json:"ids"`
	Type  string  `json:"type"`
	DSL   string  `json:"dsl"`
	All   bool    `json:"all"`
	Limit int     `json:"limit"`
}

type assetProbeSnapshot struct {
	ID         string `json:"id"`
	State      string `json:"state"` // running|done|error
	Total      int    `json:"total"`
	Done       int    `json:"done"`
	Alive      int    `json:"alive"`
	Offline    int    `json:"offline"`
	Errors     int    `json:"errors"`
	Truncated  bool   `json:"truncated"`
	StartedAt  string `json:"started_at"`
	FinishedAt string `json:"finished_at,omitempty"`
	LastError  string `json:"last_error,omitempty"`
}

type assetProbeJob struct {
	mu         sync.Mutex
	id         string
	state      string
	total      int
	done       int
	alive      int
	offline    int
	errors     int
	truncated  bool
	startedAt  string
	finishedAt string
	lastError  string
}

func (j *assetProbeJob) snapshot() assetProbeSnapshot {
	j.mu.Lock()
	defer j.mu.Unlock()
	return assetProbeSnapshot{
		ID: j.id, State: j.state, Total: j.total, Done: j.done,
		Alive: j.alive, Offline: j.offline, Errors: j.errors,
		Truncated: j.truncated, StartedAt: j.startedAt,
		FinishedAt: j.finishedAt, LastError: j.lastError,
	}
}

func (j *assetProbeJob) recordResult(info db.AssetProbeInfo, writeErr error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.done++
	if info.Status == "alive" {
		j.alive++
	} else {
		j.offline++
	}
	if writeErr != nil {
		j.errors++
		j.lastError = trimProbeError(writeErr.Error())
	}
}

func (j *assetProbeJob) finish(err error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.finishedAt = time.Now().UTC().Format(time.RFC3339)
	if err != nil {
		j.state = "error"
		j.lastError = trimProbeError(err.Error())
		return
	}
	j.state = "done"
}

// startAssetProbe POST /api/assets/probe. The request either names explicit
// asset ids or a type/DSL/all scope; one job runs at a time per server.
func (s *Server) startAssetProbe(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	var req assetProbeRequest
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效: "+err.Error())
		return
	}
	if len(req.IDs) == 0 && !req.All && strings.TrimSpace(req.Type) == "" && strings.TrimSpace(req.DSL) == "" {
		writeErr(w, http.StatusBadRequest, "请选中资产，或指定 type/dsl/all 范围")
		return
	}
	if strings.TrimSpace(req.DSL) != "" {
		if err := db.ValidateDSL(req.DSL); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	assets, truncated, err := collectProbeAssets(as, req)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	job := &assetProbeJob{
		id:        fmt.Sprintf("probe-%d", time.Now().UnixNano()),
		state:     "running",
		total:     len(assets),
		truncated: truncated,
		startedAt: time.Now().UTC().Format(time.RFC3339),
	}
	s.probeMu.Lock()
	if s.probeJob != nil {
		if prev := s.probeJob.snapshot(); prev.State == "running" {
			s.probeMu.Unlock()
			writeJSON(w, http.StatusConflict, map[string]any{"error": "探活任务进行中", "job": prev})
			return
		}
	}
	s.probeJob = job
	s.probeMu.Unlock()

	go s.runAssetProbe(job, as, assets)
	writeJSON(w, http.StatusAccepted, map[string]any{"job": job.snapshot()})
}

// getAssetProbe GET /api/assets/probe returns the current/last job snapshot.
func (s *Server) getAssetProbe(w http.ResponseWriter, r *http.Request) {
	s.probeMu.Lock()
	job := s.probeJob
	s.probeMu.Unlock()
	if job == nil {
		writeJSON(w, http.StatusOK, map[string]any{"job": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": job.snapshot()})
}

func collectProbeAssets(as *db.AssetStore, req assetProbeRequest) ([]*db.Asset, bool, error) {
	limit := req.Limit
	if limit <= 0 {
		limit = assetProbeDefaultLimit
	}
	if limit > assetProbeMaxLimit {
		limit = assetProbeMaxLimit
	}
	if len(req.IDs) > 0 {
		truncated := len(req.IDs) > limit
		ids := req.IDs
		if truncated {
			ids = ids[:limit]
		}
		assets, err := as.GetByIDs(ids)
		return assets, truncated, err
	}
	total, err := as.CountDSL(req.DSL, req.Type, 0)
	if err != nil {
		return nil, false, err
	}
	truncated := total > limit
	if total > limit {
		total = limit
	}
	assets := make([]*db.Asset, 0, total)
	for offset := 0; offset < total; offset += assetProbePageSize {
		pageSize := assetProbePageSize
		if remaining := total - offset; remaining < pageSize {
			pageSize = remaining
		}
		page, err := as.QueryDSL(req.DSL, req.Type, 0, pageSize, offset)
		if err != nil {
			return nil, truncated, err
		}
		assets = append(assets, page...)
		if len(page) < pageSize {
			break
		}
	}
	return assets, truncated, nil
}

func (s *Server) runAssetProbe(job *assetProbeJob, as *db.AssetStore, assets []*db.Asset) {
	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	sem := make(chan struct{}, assetProbeConcurrency)
	var wg sync.WaitGroup
	for _, a := range assets {
		select {
		case <-ctx.Done():
			wg.Wait()
			job.finish(ctx.Err())
			return
		case sem <- struct{}{}:
		}
		wg.Add(1)
		go func(a *db.Asset) {
			defer wg.Done()
			defer func() { <-sem }()
			info := probeAsset(ctx, a)
			err := as.RecordAssetProbe(a.ID, info)
			job.recordResult(info, err)
		}(a)
	}
	wg.Wait()
	job.finish(nil)
}
