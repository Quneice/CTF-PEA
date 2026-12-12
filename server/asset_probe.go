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
	probeHTTPTimeout = 4 * time.Second
	probeTCPTimeout  = 2 * time.Second
	probeDNSTimeout  = 2 * time.Second
	probePortTimeout = 1 * time.Second
)

var probeHTTPClient = &http.Client{
	Timeout: probeHTTPTimeout,
	Transport: &http.Transport{
		// 资产探活也是目标流量：经平台本地转发器出网，避免真实 IP 泄露。
		Proxy:               egressProxyFunc,
		TLSClientConfig:     &tls.Config{InsecureSkipVerify: true}, // pentest targets often use self-signed certs
		MaxIdleConns:        512,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     30 * time.Second,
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
		info.Method = "tcp"
		ports := plan.Ports
		if len(ports) == 0 {
			// service: Target is already host:port
			if _, _, err := net.SplitHostPort(plan.Target); err == nil {
				if err := dialProbe(ctx, plan.Target, probeTCPTimeout); err != nil {
					info.Error = trimProbeError(err.Error())
					return finish("offline")
				}
				return finish("alive")
			}
			ports = []int{80, 443, 22}
		}
		addr, err := dialProbeAny(ctx, plan.Target, ports)
		if err != nil {
			info.Error = trimProbeError(err.Error())
			return finish("offline")
		}
		info.Target = addr
		return finish("alive")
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
		// Timeouts are the slow path; don't spend another TCP timeout on a host
		// that is already black-holed. Fast failures (refused/reset/TLS) still
		// get a TCP second opinion because it costs almost nothing.
		lower := strings.ToLower(err.Error())
		if ctx.Err() != nil || strings.Contains(lower, "timeout") || strings.Contains(lower, "deadline exceeded") {
			info.Error = trimProbeError(err.Error())
			return finish("offline")
		}
		port := u.Port()
		if port == "" {
			if u.Scheme == "https" {
				port = "443"
			} else {
				port = "80"
			}
		}
		addr := net.JoinHostPort(u.Hostname(), port)
		if dialErr := dialProbe(ctx, addr, probePortTimeout); dialErr == nil {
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
	// TCP 探活没有 HTTP 语义，但可以经本地转发器的 CONNECT 出网；这样端口
	// 探活同样走全局代理，不会从本机直连目标。转发器未安装时退回直连。
	if u := EgressProxyURL(addr); u != nil {
		dctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		conn, err := dialHTTPConnect(dctx, u, addr)
		if err != nil {
			return err
		}
		return conn.Close()
	}
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	return conn.Close()
}

// dialProbeAny races up to 8 candidate ports for one host, returning the first
// successful address. IP assets without open_ports use this to avoid paying
// 3× the TCP timeout sequentially.
func dialProbeAny(ctx context.Context, host string, ports []int) (string, error) {
	if len(ports) == 0 {
		return "", fmt.Errorf("没有可探测的端口")
	}
	dctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		addr string
		err  error
	}
	ch := make(chan result, len(ports))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	valid := 0
	for _, port := range ports {
		if port <= 0 || port > 65535 {
			continue
		}
		valid++
		wg.Add(1)
		go func(port int) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-dctx.Done():
				ch <- result{err: dctx.Err()}
				return
			}
			defer func() { <-sem }()
			addr := net.JoinHostPort(host, strconv.Itoa(port))
			ch <- result{addr: addr, err: dialProbe(dctx, addr, probePortTimeout)}
		}(port)
	}
	if valid == 0 {
		return "", fmt.Errorf("没有可探测的端口")
	}
	go func() {
		wg.Wait()
		close(ch)
	}()
	var lastErr error
	for r := range ch {
		if r.err == nil {
			return r.addr, nil
		}
		lastErr = r.err
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有可探测的端口")
	}
	return "", lastErr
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
	assetProbeConcurrency = 512
	assetProbePageSize    = 1000
)

type assetProbeRequest struct {
	IDs  []int64 `json:"ids"`
	Type string  `json:"type"`
	DSL  string  `json:"dsl"`
	All  bool    `json:"all"`
}

type assetProbeSnapshot struct {
	ID         string `json:"id"`
	State      string `json:"state"` // running|done|error
	Total      int    `json:"total"`
	Done       int    `json:"done"`
	Alive      int    `json:"alive"`
	Offline    int    `json:"offline"`
	Errors     int    `json:"errors"`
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
		StartedAt: j.startedAt, FinishedAt: j.finishedAt, LastError: j.lastError,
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
	if j.done != j.total {
		j.total = j.done // rows added/deleted while streaming
	}
	j.state = "done"
}

// assetProbeSource streams probe targets from the DB in pages. Nothing is
// preloaded, so probing "all" is no longer capped by an in-memory limit.
type assetProbeSource struct {
	as       *db.AssetStore
	ids      []int64
	dsl      string
	typ      string
	pageSize int
}

func newProbeSource(as *db.AssetStore, req assetProbeRequest) (*assetProbeSource, int, error) {
	src := &assetProbeSource{as: as, dsl: req.DSL, typ: req.Type, pageSize: assetProbePageSize}
	if len(req.IDs) > 0 {
		src.ids = req.IDs
		return src, len(req.IDs), nil
	}
	total, err := as.CountDSL(req.DSL, req.Type, 0)
	if err != nil {
		return nil, 0, err
	}
	return src, total, nil
}

// nextOffset advances the source cursor and reports whether the scan is done.
// ID sources advance by the requested chunk size even when a chunk contains no
// rows (deleted ids), so a hole cannot stop the scan early.
func (src *assetProbeSource) nextOffset(offset, n int) (int, bool) {
	if len(src.ids) > 0 {
		next := offset + src.pageSize
		return next, next >= len(src.ids)
	}
	return offset + n, n < src.pageSize
}

func (src *assetProbeSource) page(offset int) ([]*db.Asset, error) {
	limit := src.pageSize
	if len(src.ids) > 0 {
		if offset >= len(src.ids) {
			return nil, nil
		}
		end := offset + limit
		if end > len(src.ids) {
			end = len(src.ids)
		}
		return src.as.GetByIDs(src.ids[offset:end])
	}
	return src.as.QueryDSL(src.dsl, src.typ, 0, limit, offset)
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
	src, total, err := newProbeSource(as, req)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	job := &assetProbeJob{
		id:        fmt.Sprintf("probe-%d", time.Now().UnixNano()),
		state:     "running",
		total:     total,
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

	go s.runAssetProbe(job, as, src)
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

type probeOutcome struct {
	id   int64
	info db.AssetProbeInfo
}

func safeProbeAsset(ctx context.Context, a *db.Asset) (info db.AssetProbeInfo) {
	defer func() {
		if r := recover(); r != nil {
			info = db.AssetProbeInfo{
				Status: "offline", Error: fmt.Sprintf("探活 panic: %v", r),
				At: time.Now().UTC().Format(time.RFC3339),
			}
		}
	}()
	return probeAsset(ctx, a)
}

func (s *Server) runAssetProbe(job *assetProbeJob, as *db.AssetStore, src *assetProbeSource) {
	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	work := make(chan *db.Asset, assetProbeConcurrency*2)
	results := make(chan probeOutcome, assetProbeConcurrency*2)

	// One writer keeps SQLite to a single write stream and flushes transactions
	// in batches, while 512 probes run.
	var writerWG sync.WaitGroup
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		const batchSize = 512
		batch := make([]db.AssetProbeResult, 0, batchSize)
		flush := func() {
			if len(batch) == 0 {
				return
			}
			if err := as.RecordAssetProbes(batch); err != nil {
				// Isolate a bad row instead of losing the whole batch.
				for _, it := range batch {
					job.recordResult(it.Info, as.RecordAssetProbe(it.ID, it.Info))
				}
			} else {
				for _, it := range batch {
					job.recordResult(it.Info, nil)
				}
			}
			batch = batch[:0]
		}
		for o := range results {
			batch = append(batch, db.AssetProbeResult{ID: o.id, Info: o.info})
			if len(batch) >= batchSize {
				flush()
			}
		}
		flush()
	}()

	var workers sync.WaitGroup
	for i := 0; i < assetProbeConcurrency; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for a := range work {
				results <- probeOutcome{id: a.ID, info: safeProbeAsset(ctx, a)}
			}
		}()
	}

	var runErr error
	offset := 0
produce:
	for {
		if err := ctx.Err(); err != nil {
			runErr = err
			break
		}
		page, err := src.page(offset)
		if err != nil {
			runErr = err
			break
		}
		for _, a := range page {
			select {
			case work <- a:
			case <-ctx.Done():
				runErr = ctx.Err()
				break produce
			}
		}
		next, done := src.nextOffset(offset, len(page))
		offset = next
		if done {
			break
		}
	}

	close(work)
	workers.Wait()
	close(results)
	writerWG.Wait()
	job.finish(runErr)
}
