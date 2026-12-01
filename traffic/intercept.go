package traffic

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	mproxy "github.com/lqqyt2423/go-mitmproxy/proxy"
)

// HTTP 拦截 addon：在 go-mitmproxy 的 Request/Response 事件（报文全量缓冲后）挂起
// 命中的 flow，等 UI 决策（放行 / 修改后放行 / 丢弃）或超时自动放行。
// 队列满时 fail-closed：请求方向代答 503 丢弃，响应方向不挂起原样放行。
// CONNECT 隧道、WebSocket、SSE 流量不挂起（走库的独立钩子）。

type InterceptRule struct {
	Host string `json:"host"`
	Path string `json:"path"`
}

type InterceptDirection string

const (
	DirectionRequest  InterceptDirection = "request"
	DirectionResponse InterceptDirection = "response"
)

type PendingEntry struct {
	ID         string             `json:"id"`
	Direction  InterceptDirection `json:"direction"`
	Method     string             `json:"method"`
	URL        string             `json:"url"`
	StatusCode int                `json:"status_code,omitempty"`
	Raw        []byte             `json:"raw"`
	CreatedAt  time.Time          `json:"created_at"`
	Deadline   time.Time          `json:"deadline"`
}

type InterceptState struct {
	Enabled        bool            `json:"enabled"`
	Rules          []InterceptRule `json:"rules"`
	TimeoutSeconds int             `json:"timeout_seconds"`
	MaxPending     int             `json:"max_pending"`
	PendingCount   int             `json:"pending_count"`
}

const (
	actionForward         = "forward"
	actionForwardModified = "forward_modified"
	actionDrop            = "drop"
)

// 决策错误的哨兵分类:未知 id(条目已消失,客户端应刷新队列)与
// 非法决策(动作/raw 问题,客户端应改请求)。HTTP 层据此映射 404/400。
var (
	ErrUnknownPending = errors.New("未知挂起 id（可能已超时放行）")
	ErrBadDecision    = errors.New("非法决策")
)

type decision struct {
	action  string
	rawReq  *http.Request
	rawResp *http.Response
}

type pendingInternal struct {
	entry   PendingEntry
	ch      chan struct{}
	decided bool
	dec     decision
}

type HttpIntercept struct {
	mproxy.BaseAddon // 补齐 Addon 接口的默认空实现
	mu               sync.Mutex
	enabled          bool
	rules            []InterceptRule
	timeout          time.Duration
	maxPending       int
	pending          map[string]*pendingInternal
	seq              uint64
	subs             map[chan struct{}]struct{}
}

func newIntercept(timeout time.Duration, maxPending int) *HttpIntercept {
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	if maxPending <= 0 {
		maxPending = 200
	}
	return &HttpIntercept{
		timeout:    timeout,
		maxPending: maxPending,
		pending:    make(map[string]*pendingInternal),
		subs:       make(map[chan struct{}]struct{}),
	}
}

// State 返回拦截器当前状态的快照。
func (ic *HttpIntercept) State() InterceptState {
	ic.mu.Lock()
	defer ic.mu.Unlock()
	return InterceptState{
		Enabled:        ic.enabled,
		Rules:          append([]InterceptRule(nil), ic.rules...),
		TimeoutSeconds: int(ic.timeout / time.Second),
		MaxPending:     ic.maxPending,
		PendingCount:   len(ic.pending),
	}
}

// SetConfig 更新开关/规则/超时。timeoutSeconds <= 0 表示保留当前超时。
// 关闭拦截时 drain 全部挂起（原样放行），防止浏览器侧永久卡死。
func (ic *HttpIntercept) SetConfig(enabled bool, rules []InterceptRule, timeoutSeconds int) {
	ic.mu.Lock()
	if timeoutSeconds > 0 {
		ic.timeout = time.Duration(timeoutSeconds) * time.Second
	}
	ic.rules = append([]InterceptRule(nil), rules...)
	ic.enabled = enabled
	var drained []*pendingInternal
	if !enabled {
		for id, p := range ic.pending {
			delete(ic.pending, id)
			drained = append(drained, p)
		}
		for _, p := range drained {
			p.dec = decision{action: actionForward}
			p.decided = true
			close(p.ch)
		}
	}
	ic.mu.Unlock()
	ic.notify()
}

// PendingSnapshot 返回挂起队列快照（含 raw 报文）。
func (ic *HttpIntercept) PendingSnapshot() []PendingEntry {
	ic.mu.Lock()
	defer ic.mu.Unlock()
	out := make([]PendingEntry, 0, len(ic.pending))
	for _, p := range ic.pending {
		out = append(out, p.entry)
	}
	return out
}

// Decide 对挂起项做决策。forward_modified 的 raw 必须是可解析的完整 HTTP 报文。
// 决策与超时互斥：先到者生效（decided 标记 + 同一把锁保证）。
func (ic *HttpIntercept) Decide(id, action string, raw []byte) error {
	switch action {
	case actionForward, actionForwardModified, actionDrop:
	default:
		return fmt.Errorf("%w: 未知决策动作 %q", ErrBadDecision, action)
	}

	dec := decision{action: action}
	if action == actionForwardModified {
		if len(raw) == 0 {
			return fmt.Errorf("%w: forward_modified 需要 raw 报文", ErrBadDecision)
		}
		// 在 Decide 阶段先按方向校验解析，让编辑错误立刻反馈给 UI。
		// 方向在 parse 时未知（decision 先于方向存储），故按请求→响应双试，
		// 由 applyDecision 按方向取用对应解析结果。
		if err := dec.parse(raw); err != nil {
			return fmt.Errorf("%w: raw 报文解析失败: %w", ErrBadDecision, err)
		}
	}

	ic.mu.Lock()
	p, ok := ic.pending[id]
	if !ok {
		ic.mu.Unlock()
		return ErrUnknownPending
	}
	delete(ic.pending, id)
	p.dec = dec
	p.decided = true
	close(p.ch)
	ic.mu.Unlock()
	ic.notify()
	return nil
}

// Subscribe 返回变更通知通道（入队/出队/状态变更时收到信号）与取消函数。
func (ic *HttpIntercept) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	ic.mu.Lock()
	ic.subs[ch] = struct{}{}
	ic.mu.Unlock()
	cancel := func() {
		ic.mu.Lock()
		delete(ic.subs, ch)
		ic.mu.Unlock()
	}
	return ch, cancel
}

func (ic *HttpIntercept) notify() {
	ic.mu.Lock()
	defer ic.mu.Unlock()
	for ch := range ic.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// —— addon 钩子 ——

// Request 在请求报文全量读完后调用；挂起时阻塞该 flow 的转发。
func (ic *HttpIntercept) Request(f *mproxy.Flow) {
	ic.interceptFlow(f, DirectionRequest)
}

// Response 在响应报文全量读完后调用；挂起时阻塞响应回写。
func (ic *HttpIntercept) Response(f *mproxy.Flow) {
	ic.interceptFlow(f, DirectionResponse)
}

func (ic *HttpIntercept) interceptFlow(f *mproxy.Flow, dir InterceptDirection) {
	if f == nil || f.Request == nil || f.Request.URL == nil {
		return
	}
	// 隧道与非缓冲流不拦：CONNECT 升级、WebSocket、SSE、库标记的 stream。
	if f.Request.Method == http.MethodConnect || !f.Request.URL.IsAbs() ||
		f.WebSocket != nil || f.SSE != nil || f.Stream {
		return
	}

	ic.mu.Lock()
	if !ic.enabled {
		ic.mu.Unlock()
		return
	}
	host := f.Request.URL.Host
	path := f.Request.URL.RequestURI()
	if !ic.matchLocked(host, path) {
		ic.mu.Unlock()
		return
	}
	if len(ic.pending) >= ic.maxPending {
		ic.mu.Unlock()
		// fail-closed：请求方向代答 503 丢弃；响应方向不挂起直接放行。
		if dir == DirectionRequest {
			f.Response = &mproxy.Response{
				StatusCode: http.StatusServiceUnavailable,
				Header:     http.Header{"Content-Type": []string{"text/plain; charset=utf-8"}},
				Body:       []byte("HTTP 拦截队列已满（上限 200），该请求已被丢弃"),
			}
			ic.notify()
		}
		return
	}

	p := &pendingInternal{ch: make(chan struct{})}
	p.entry = PendingEntry{
		ID:        fmt.Sprintf("ic-%d", ic.seq),
		Direction: dir,
		Method:    f.Request.Method,
		URL:       f.Request.URL.String(),
		CreatedAt: time.Now(),
		Deadline:  time.Now().Add(ic.timeout),
	}
	if dir == DirectionRequest {
		p.entry.Raw = dumpFlowRequest(f)
	} else {
		if f.Response == nil {
			ic.mu.Unlock()
			return
		}
		p.entry.StatusCode = f.Response.StatusCode
		p.entry.Raw = dumpFlowResponse(f)
	}
	ic.pending[p.entry.ID] = p
	ic.seq++
	timeout := ic.timeout
	ic.mu.Unlock()
	ic.notify()

	// 等 UI 决策或超时（等待在锁外，决策读取回锁内）。
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-p.ch:
	case <-timer.C:
	}

	ic.mu.Lock()
	decided, dec := p.decided, p.dec
	timedOut := false
	if !decided {
		delete(ic.pending, p.entry.ID) // 超时路径：从队列移除，避免幽灵挂起项
		timedOut = true
	}
	ic.mu.Unlock()
	if timedOut {
		// 队列变了必须广播(notify 自己取锁,须在解锁后调用),否则 SSE 端残留幽灵条目。
		ic.notify()
		// 超时：原样放行。若 Decide 恰在其后到来，map 里已无该项，返回未知 id 错误。
		dec = decision{action: actionForward}
	}
	applyDecision(f, dir, dec)
}

// matchLocked 要求调用方持有 mu（只读，锁仅为与配置写入互斥）。
func (ic *HttpIntercept) matchLocked(host, path string) bool {
	if len(ic.rules) == 0 {
		return true
	}
	for _, r := range ic.rules {
		hostOK := r.Host == "" || strings.Contains(host, r.Host)
		pathOK := r.Path == "" || strings.Contains(path, r.Path)
		if hostOK && pathOK {
			return true
		}
	}
	return false
}

// —— 报文构造与写回 ——

func dumpFlowRequest(f *mproxy.Flow) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s HTTP/1.1\r\n", f.Request.Method, f.Request.URL.RequestURI())
	fmt.Fprintf(&b, "Host: %s\r\n", f.Request.URL.Host)
	writeHeaderLines(&b, f.Request.Header, "Host")
	b.WriteString("\r\n")
	b.Write(f.Request.Body)
	return []byte(b.String())
}

func dumpFlowResponse(f *mproxy.Flow) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, "HTTP/1.1 %d %s\r\n", f.Response.StatusCode, http.StatusText(f.Response.StatusCode))
	writeHeaderLines(&b, f.Response.Header, "")
	b.WriteString("\r\n")
	b.Write(f.Response.Body)
	return []byte(b.String())
}

func writeHeaderLines(b *strings.Builder, h http.Header, skip string) {
	for key, vals := range h {
		if skip != "" && strings.EqualFold(key, skip) {
			continue
		}
		for _, v := range vals {
			fmt.Fprintf(b, "%s: %s\r\n", key, v)
		}
	}
}

// splitRawBody 按 raw 语义切分：空行（\r\n\r\n 或 \n\n）之后的全部字节就是报文体，
// 不依赖 Content-Length/chunked 框架（编辑器语义与 Burp 一致）。
func splitRawBody(raw []byte) (head []byte, body []byte, ok bool) {
	if i := bytes.Index(raw, []byte("\r\n\r\n")); i >= 0 {
		return raw[:i+4], raw[i+4:], true
	}
	if i := bytes.Index(raw, []byte("\n\n")); i >= 0 {
		return raw[:i+2], raw[i+2:], true
	}
	return nil, nil, false
}

// parse 解析编辑后的 raw 报文（forward_modified 的前置校验）。
// 按请求形态优先解析，失败再按响应形态；两种都失败才报错。
// 体取自空行之后的全部字节（编辑器语义），而非框架推导。
func (d *decision) parse(raw []byte) error {
	head, body, ok := splitRawBody(raw)
	if !ok {
		return errors.New("raw 报文缺少空行分隔（无报文体边界）")
	}
	if req, rerr := http.ReadRequest(bufio.NewReader(bytes.NewReader(head))); rerr == nil {
		req.Body = io.NopCloser(bytes.NewReader(body))
		d.rawReq = req
		return nil
	}
	resp, serr := http.ReadResponse(bufio.NewReader(bytes.NewReader(head)), &http.Request{Method: http.MethodGet})
	if serr != nil {
		return errors.New("既非合法请求报文也非合法响应报文")
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	d.rawResp = resp
	return nil
}

// applyDecision 把决策写回 flow。dec.rawReq/rawResp 已在 Decide 阶段解析校验。
func applyDecision(f *mproxy.Flow, dir InterceptDirection, dec decision) {
	switch dec.action {
	case actionDrop:
		if dir == DirectionRequest {
			f.Response = &mproxy.Response{
				StatusCode: http.StatusForbidden,
				Header:     http.Header{"Content-Type": []string{"text/plain; charset=utf-8"}},
				Body:       []byte("HTTP 拦截：该请求已被丢弃"),
			}
		} else if f.Response != nil {
			f.Response.StatusCode = http.StatusGatewayTimeout
			f.Response.Header = http.Header{"Content-Type": []string{"text/plain; charset=utf-8"}}
			f.Response.Body = nil
			f.Response.BodyReader = nil
		}
	case actionForwardModified:
		if dir == DirectionRequest && dec.rawReq != nil {
			pr := dec.rawReq
			body, _ := io.ReadAll(pr.Body)
			f.Request.Method = pr.Method
			// 请求行编辑语义：raw 的 path/query 覆盖原请求；raw 带绝对 URL 时整体替换
			// （即改写目标 host/scheme）。仅相对 URL 时保留原 host，只套用路径与查询。
			if pr.URL != nil {
				if pr.URL.IsAbs() && pr.URL.Host != "" {
					f.Request.URL = pr.URL
				} else {
					merged := *f.Request.URL
					if pr.URL.Path != "" {
						merged.Path = pr.URL.Path
					}
					merged.RawPath = pr.URL.RawPath
					merged.RawQuery = pr.URL.RawQuery
					f.Request.URL = &merged
				}
			}
			f.Request.Header = pr.Header
			f.Request.Body = body
			if pr.Host != "" {
				f.Request.Header.Set("Host", pr.Host)
			}
			setContentLength(f.Request.Header, len(body))
		} else if dir == DirectionResponse && dec.rawResp != nil {
			pr := dec.rawResp
			body, _ := io.ReadAll(pr.Body)
			f.Response.StatusCode = pr.StatusCode
			f.Response.Header = pr.Header
			f.Response.Body = body
			f.Response.BodyReader = nil
			setContentLength(f.Response.Header, len(body))
		}
	}
}

func setContentLength(h http.Header, n int) {
	if n > 0 {
		h.Set("Content-Length", fmt.Sprintf("%d", n))
	} else {
		h.Del("Content-Length")
	}
}
