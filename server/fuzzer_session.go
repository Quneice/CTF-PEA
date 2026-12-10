package server

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// HTTP 爆破会话与执行引擎:组合遍历、worker 池、结果记录、停止语义。
// REST/SSE 编排在 fuzzer.go。

const (
	fuzzMaxResults     = 5000                   // 单攻击结果上限(超出丢弃计数)
	fuzzBodyPreviewCap = 64 << 10               // 结果 body 预览截断
	fuzzDefaultTimeout = repeaterDefaultTimeout // 单请求超时,沿用重放器默认
)

var fuzzIDSeq atomic.Int64

type fuzzResult struct {
	Index     int               `json:"index"`
	Combo     map[string]string `json:"combo"`
	Status    int               `json:"status"`
	RespLen   int               `json:"resp_len"`
	ElapsedMs int64             `json:"elapsed_ms"`
	Error     string            `json:"error,omitempty"`
	Body      string            `json:"body"`
	Hit       bool              `json:"hit,omitempty"`
}

// fuzzCaptchaConfig 验证码策略:none/empty/wildcard/fixed/ocr。
// captcha 为保留位置名(模板 {{captcha}}),不进 payloads。
type fuzzCaptchaConfig struct {
	Mode        string     `json:"mode"`
	Value       string     `json:"value"`
	CaptchaRaw  string     `json:"captcha_raw"`
	OcrBackend  OcrBackend `json:"ocr_backend"`
	HitKeywords []string   `json:"hit_keywords"`
	StopOnHit   bool       `json:"stop_on_hit"`
}

type fuzzOpts struct {
	templateRaw   string
	mode          FuzzMode
	sets          map[string][]string
	concurrency   int
	recordTraffic bool
	captcha       fuzzCaptchaConfig
}

type fuzzSession struct {
	id        string
	opts      fuzzOpts
	combos    []map[string]string
	total     int
	createdAt time.Time
	// 会话级共享 client:keep-alive 让连接数 ≈ 并发数,而不是组合数
	// (Windows 上逐请求新建 transport 会耗尽临时端口)。
	client *http.Client

	mu      sync.Mutex
	results []fuzzResult
	dropped int
	done    bool
	subs    map[chan struct{}]struct{}

	stopOnce sync.Once
	stopCh   chan struct{}
	doneCh   chan struct{}
}

func setsGet(sets map[string][]string, key string) ([]string, bool) {
	v, ok := sets[key]
	return v, ok
}

// newFuzzSession 校验并物化组合(不注册、不启动)。
func (s *Server) newFuzzSession(opts fuzzOpts) (*fuzzSession, error) {
	allPositions := ParseFuzzPositions(opts.templateRaw)
	hasCaptcha := false
	positions := make([]string, 0, len(allPositions))
	for _, p := range allPositions {
		if p == "captcha" {
			hasCaptcha = true
			continue
		}
		positions = append(positions, p)
	}
	if len(allPositions) == 0 {
		return nil, fmt.Errorf("模板中没有 {{...}} 占位符")
	}
	cfg := opts.captcha
	if cfg.Mode == "" {
		cfg.Mode = "none"
	}
	if _, ok := setsGet(opts.sets, "captcha"); ok {
		return nil, fmt.Errorf("captcha 为保留位置名,不能作为 payload 位置")
	}
	if hasCaptcha {
		switch cfg.Mode {
		case "none":
			return nil, fmt.Errorf("模板含 {{captcha}},需配置验证码策略(empty/wildcard/fixed/ocr)")
		case "ocr":
			if strings.TrimSpace(cfg.CaptchaRaw) == "" {
				return nil, fmt.Errorf("OCR 模式需要验证码包(captcha_raw)")
			}
			if cfg.OcrBackend != OcrTesseract && cfg.OcrBackend != OcrDdddocr {
				return nil, fmt.Errorf("未知 OCR 后端: %q(可选 tesseract/ddddocr)", cfg.OcrBackend)
			}
		}
	}
	lens := make([]int, len(positions))
	for i, p := range positions {
		lens[i] = len(opts.sets[p])
	}
	if total := CountFuzzCombos(opts.mode, lens); total > FuzzMaxCombos {
		return nil, fmt.Errorf("组合总数 %d 超过上限 %d", total, FuzzMaxCombos)
	}
	combos, err := BuildFuzzCombos(opts.mode, positions, opts.sets)
	if err != nil {
		return nil, err
	}
	return &fuzzSession{
		id:        fmt.Sprintf("fz%d", fuzzIDSeq.Add(1)),
		opts:      opts,
		combos:    combos,
		total:     len(combos),
		createdAt: time.Now(),
		subs:      map[chan struct{}]struct{}{},
		stopCh:    make(chan struct{}),
		doneCh:    make(chan struct{}),
	}, nil
}

func (sess *fuzzSession) isDone() bool {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return sess.done
}

func (sess *fuzzSession) droppedLoad() int {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return sess.dropped
}

func (sess *fuzzSession) snapshotResults() []fuzzResult {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	out := make([]fuzzResult, len(sess.results))
	copy(out, sess.results)
	return out
}

// subscribe 返回变更通知通道与退订函数(结果追加/完成时唤醒)。
func (sess *fuzzSession) subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	sess.mu.Lock()
	sess.subs[ch] = struct{}{}
	sess.mu.Unlock()
	cancel := func() {
		sess.mu.Lock()
		delete(sess.subs, ch)
		sess.mu.Unlock()
	}
	return ch, cancel
}

func (sess *fuzzSession) notify() {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	for ch := range sess.subs {
		select {
		case ch <- struct{}{}:
		default: // 慢消费者合并突发,不阻塞
		}
	}
}

// Stop 请求停止:在途请求跑完,不再派发新 combo。
func (sess *fuzzSession) Stop() {
	sess.stopOnce.Do(func() { close(sess.stopCh) })
}

// runFuzz 启动 worker 池并立即返回;完成(或停止耗尽)后关闭 doneCh。
func (s *Server) runFuzz(sess *fuzzSession) {
	record := sess.opts.recordTraffic
	sess.client = s.repeaterClient(clampRepeaterTimeout(fuzzDefaultTimeout),
		repeaterSendRequest{UseRecordingProxy: &record}, nil)
	conc := sess.opts.concurrency
	if conc < 1 {
		conc = 1
	}
	if conc > 50 {
		conc = 50
	}
	idxCh := make(chan int)
	var wg sync.WaitGroup
	for i := 0; i < conc; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range idxCh {
				res := s.executeFuzzCombo(context.Background(), sess, idx)
				sess.appendResult(res)
			}
		}()
	}
	// 生产者:stop 后不再派发;channel 关闭让 worker 自然退出(在途请求跑完)。
	go func() {
		defer close(idxCh)
		for idx := range sess.combos {
			select {
			case <-sess.stopCh:
				return
			case idxCh <- idx:
			}
		}
	}()
	go func() {
		wg.Wait()
		sess.mu.Lock()
		sess.done = true
		sess.mu.Unlock()
		sess.notify()
		close(sess.doneCh)
	}()
}

func (sess *fuzzSession) appendResult(res fuzzResult) {
	sess.mu.Lock()
	if len(sess.results) < fuzzMaxResults {
		sess.results = append(sess.results, res)
	} else {
		sess.dropped++
	}
	sess.mu.Unlock()
	sess.notify()
}

// splitRawRequest 解析 raw 报文:头经 http.ReadRequest,体不依赖 CL/TE——
// 取首个 \r\n\r\n 之后的剩余文本(编辑器里的报文就是事实,CL 缺失/错误
// 不得静默清空 body)。
func splitRawRequest(raw string) (req *http.Request, body string, err error) {
	req, err = http.ReadRequest(bufio.NewReader(bytes.NewReader([]byte(raw))))
	if err != nil {
		return nil, "", fmt.Errorf("模板解析失败: %v", err)
	}
	sep := strings.Index(raw, "\r\n\r\n")
	if sep >= 0 {
		body = raw[sep+4:]
	}
	return req, body, nil
}

// structuredFromRaw 把替换后的 raw 模板还原成结构化请求(保留全部头与体)。
func structuredFromRaw(raw string) (repeaterSendRequest, error) {
	req, body, err := splitRawRequest(raw)
	if err != nil {
		return repeaterSendRequest{}, err
	}
	if req.URL == nil || !req.URL.IsAbs() {
		return repeaterSendRequest{}, fmt.Errorf("请求行必须是绝对 URL(与重放器一致)")
	}
	headers := map[string]string{}
	for k, vs := range req.Header {
		if len(vs) > 0 {
			headers[k] = vs[0]
		}
	}
	if req.Host != "" {
		headers["Host"] = req.Host
	}
	return repeaterSendRequest{
		Method:    &req.Method,
		URL:       req.URL.String(),
		Headers:   headers,
		Body:      body,
		TimeoutMs: fuzzDefaultTimeout,
	}, nil
}

// executeFuzzCombo 替换单个组合并发送;所有失败都进 Error 字段,不 panic。
func (s *Server) executeFuzzCombo(ctx context.Context, sess *fuzzSession, idx int) fuzzResult {
	combo := sess.combos[idx]
	res := fuzzResult{Index: idx, Combo: combo}
	replaced := ApplyFuzzTemplate(sess.opts.templateRaw, combo)
	// 验证码策略:解析验证码值并替换 {{captcha}}(含 {{ captcha }} 空白写法;
	// 识别失败重试 1 次,仍失败值置空继续发,结果 Error 标注);OCR 拉图的
	// Set-Cookie 合并进登录包。
	cfg := sess.opts.captcha
	var captchaCookies []string
	if cfg.Mode != "" && cfg.Mode != "none" && fuzzCaptchaRe.MatchString(replaced) {
		val, cookies, cerr := s.resolveFuzzCaptcha(ctx, cfg)
		captchaCookies = cookies
		if cerr != nil {
			res.Error = "验证码识别失败: " + cerr.Error()
		}
		replaced = fuzzCaptchaRe.ReplaceAllLiteralString(replaced, val)
		replaced = recomputeFuzzCL(replaced)
	}
	in, err := structuredFromRaw(replaced)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	if len(captchaCookies) > 0 {
		in.Headers["Cookie"] = mergeCookieHeader(in.Headers["Cookie"], captchaCookies)
	}
	record := sess.opts.recordTraffic
	in.UseRecordingProxy = &record
	if sess.client != nil {
		// 逐次 URL 防护在 sendWithClient 内执行(占位符可能改写目标)。
		resp := s.sendWithClient(ctx, sess.client, in)
		s.applyFuzzResponse(sess, &res, resp)
		return res
	}
	resp := s.sendStructured(ctx, in)
	s.applyFuzzResponse(sess, &res, resp)
	return res
}

// resolveFuzzCaptcha 解析验证码值;ocr 模式返回拉图捕获的 Set-Cookie。
// fixed 模式验证码包非空时也拉图以捕获 Cookie(会话绑定的复用)。
func (s *Server) resolveFuzzCaptcha(ctx context.Context, cfg fuzzCaptchaConfig) (string, []string, error) {
	switch cfg.Mode {
	case "empty":
		return "", nil, nil
	case "wildcard":
		return cfg.Value, nil, nil
	case "fixed":
		if strings.TrimSpace(cfg.CaptchaRaw) != "" {
			_, _, cookies, err := s.fetchCaptchaPackage(ctx, cfg.CaptchaRaw)
			return cfg.Value, cookies, err
		}
		return cfg.Value, nil, nil
	case "ocr":
		img, _, cookies, err := s.fetchCaptchaPackage(ctx, cfg.CaptchaRaw)
		if err != nil {
			return "", cookies, err
		}
		text, rerr := ocrRecognizeWithRetry(cfg.OcrBackend, img)
		return text, cookies, rerr
	}
	return "", nil, nil
}

// applyFuzzResponse 回填结果 + hit 关键词标记 + 命中即停。
// 已有的 res.Error(如验证码识别失败)优先保留——它比「发送成功但值可能错」更有价值。
func (s *Server) applyFuzzResponse(sess *fuzzSession, res *fuzzResult, resp repeaterSendResponse) {
	res.Status = resp.Status
	res.RespLen = resp.BodyBytes
	res.ElapsedMs = resp.ElapsedMs
	if res.Error == "" {
		res.Error = resp.Error
	}
	res.Body = fuzzTruncateBody(resp.Body)
	cfg := sess.opts.captcha
	for _, kw := range cfg.HitKeywords {
		if kw != "" && strings.Contains(res.Body, kw) {
			res.Hit = true
			break
		}
	}
	if res.Hit && cfg.StopOnHit {
		sess.Stop()
	}
}

// fuzzTruncateBody 结果预览截断到 64KiB(字节切 + 合法化 UTF-8)。
func fuzzTruncateBody(body string) string {
	if len(body) <= fuzzBodyPreviewCap {
		return body
	}
	cut := body[:fuzzBodyPreviewCap]
	return string(bytes.ToValidUTF8([]byte(cut), []byte("�")))
}
