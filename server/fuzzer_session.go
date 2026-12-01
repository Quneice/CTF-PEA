package server

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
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
}

type fuzzOpts struct {
	templateRaw   string
	mode          FuzzMode
	sets          map[string][]string
	concurrency   int
	recordTraffic bool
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

// newFuzzSession 校验并物化组合(不注册、不启动)。
func (s *Server) newFuzzSession(opts fuzzOpts) (*fuzzSession, error) {
	positions := ParseFuzzPositions(opts.templateRaw)
	if len(positions) == 0 {
		return nil, fmt.Errorf("模板中没有 {{...}} 占位符")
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

// structuredFromRaw 把替换后的 raw 模板还原成结构化请求(保留全部头与体)。
func structuredFromRaw(raw string) (repeaterSendRequest, error) {
	req, err := http.ReadRequest(bufio.NewReader(bytes.NewReader([]byte(raw))))
	if err != nil {
		return repeaterSendRequest{}, fmt.Errorf("模板解析失败: %v", err)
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
	var body strings.Builder
	if req.Body != nil {
		// 模板 CL 可能与替换后实际体长不一致:读到的部分就是真实 body,
		// EOF/unexpected EOF 都是正常的流结束,丢弃它们反而清空请求体。
		data, _ := io.ReadAll(io.LimitReader(req.Body, repeaterMaxBody+1))
		body.Write(data)
		_ = req.Body.Close()
	}
	return repeaterSendRequest{
		Method:    &req.Method,
		URL:       req.URL.String(),
		Headers:   headers,
		Body:      body.String(),
		TimeoutMs: fuzzDefaultTimeout,
	}, nil
}

// executeFuzzCombo 替换单个组合并发送;所有失败都进 Error 字段,不 panic。
func (s *Server) executeFuzzCombo(ctx context.Context, sess *fuzzSession, idx int) fuzzResult {
	combo := sess.combos[idx]
	res := fuzzResult{Index: idx, Combo: combo}
	replaced := ApplyFuzzTemplate(sess.opts.templateRaw, combo)
	in, err := structuredFromRaw(replaced)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	record := sess.opts.recordTraffic
	in.UseRecordingProxy = &record
	if sess.client != nil {
		// 逐次 URL 防护在 sendWithClient 内执行(占位符可能改写目标)。
		resp := s.sendWithClient(ctx, sess.client, in)
		res.Status = resp.Status
		res.RespLen = resp.BodyBytes
		res.ElapsedMs = resp.ElapsedMs
		res.Error = resp.Error
		res.Body = fuzzTruncateBody(resp.Body)
		return res
	}
	resp := s.sendStructured(ctx, in)
	res.Status = resp.Status
	res.RespLen = resp.BodyBytes
	res.ElapsedMs = resp.ElapsedMs
	res.Error = resp.Error
	res.Body = fuzzTruncateBody(resp.Body)
	return res
}

// fuzzTruncateBody 结果预览截断到 64KiB(字节切 + 合法化 UTF-8)。
func fuzzTruncateBody(body string) string {
	if len(body) <= fuzzBodyPreviewCap {
		return body
	}
	cut := body[:fuzzBodyPreviewCap]
	return string(bytes.ToValidUTF8([]byte(cut), []byte("�")))
}
