package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// HTTP 爆破 REST/SSE 端点与会话注册表。

const (
	fuzzMaxSessions  = 20      // 存活会话上限(LRU 驱逐最老的已完成会话)
	fuzzCreateMaxSum = 8 << 20 // 创建请求体上限(payload 集可能很大)
)

// fuzzRegistry 会话注册表:创建序 LRU,只驱逐已完成会话。
type fuzzRegistry struct {
	mu    sync.Mutex
	order []string
	sess  map[string]*fuzzSession
}

func newFuzzRegistry() *fuzzRegistry {
	return &fuzzRegistry{sess: map[string]*fuzzSession{}}
}

func (r *fuzzRegistry) add(sess *fuzzSession) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.order = append(r.order, sess.id)
	r.sess[sess.id] = sess
	for len(r.order) > fuzzMaxSessions {
		evicted := false
		for i, id := range r.order {
			s := r.sess[id]
			// 进行中的会话不驱逐(跳过驱逐下一个已完成的);全部进行中则允许暂时超限。
			if s != nil && s.isDone() {
				delete(r.sess, id)
				r.order = append(r.order[:i], r.order[i+1:]...)
				evicted = true
				break
			}
		}
		if !evicted {
			break
		}
	}
}

func (r *fuzzRegistry) get(id string) (*fuzzSession, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	sess, ok := r.sess[id]
	return sess, ok
}

func (r *fuzzRegistry) list() []*fuzzSession {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*fuzzSession, 0, len(r.order))
	for _, id := range r.order {
		if sess, ok := r.sess[id]; ok {
			out = append(out, sess)
		}
	}
	return out
}

func (s *Server) fuzzReg() *fuzzRegistry {
	s.fuzzMu.Lock()
	defer s.fuzzMu.Unlock()
	if s.fuzz == nil {
		s.fuzz = newFuzzRegistry()
	}
	return s.fuzz
}

func (s *Server) registerFuzzer(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/fuzzer/attacks", s.createFuzzAttack)
	mux.HandleFunc("GET /api/fuzzer/attacks", s.listFuzzAttacks)
	mux.HandleFunc("GET /api/fuzzer/attacks/{id}", s.getFuzzAttack)
	mux.HandleFunc("POST /api/fuzzer/attacks/{id}/stop", s.stopFuzzAttack)
	mux.HandleFunc("GET /api/fuzzer/attacks/{id}/stream", s.streamFuzzAttack)
	mux.HandleFunc("GET /api/fuzzer/ocr-backends", s.ocrBackendsEndpoint)
	mux.HandleFunc("POST /api/fuzzer/captcha-fetch", s.fetchCaptchaEndpoint)
	mux.HandleFunc("POST /api/fuzzer/captcha-ocr", s.captchaOcrEndpoint)
}

func fuzzModeValid(m FuzzMode) bool {
	switch m {
	case FuzzSniper, FuzzBatteringRam, FuzzPitchfork, FuzzClusterBomb:
		return true
	}
	return false
}

// fuzzPathID 路由 {id} 直调测试时取不到 PathValue,回退 query(与拦截 decide 同法)。
func fuzzPathID(r *http.Request) string {
	if id := r.PathValue("id"); id != "" {
		return id
	}
	return r.URL.Query().Get("id")
}

type fuzzCaptchaRequest struct {
	Mode        string   `json:"mode"`
	Value       string   `json:"value"`
	CaptchaRaw  string   `json:"captcha_raw"`
	OcrBackend  string   `json:"ocr_backend"`
	HitKeywords []string `json:"hit_keywords"`
	StopOnHit   bool     `json:"stop_on_hit"`
}

func (c *fuzzCaptchaRequest) toConfig() fuzzCaptchaConfig {
	if c == nil {
		return fuzzCaptchaConfig{}
	}
	return fuzzCaptchaConfig{
		Mode:        c.Mode,
		Value:       c.Value,
		CaptchaRaw:  c.CaptchaRaw,
		OcrBackend:  OcrBackend(c.OcrBackend),
		HitKeywords: c.HitKeywords,
		StopOnHit:   c.StopOnHit,
	}
}

type fuzzCreateRequest struct {
	TemplateRaw   string              `json:"template_raw"`
	Mode          FuzzMode            `json:"mode"`
	Concurrency   int                 `json:"concurrency"`
	RecordTraffic bool                `json:"record_traffic"`
	Payloads      map[string][]string `json:"payloads"`
	Captcha       *fuzzCaptchaRequest `json:"captcha"`
}

// normalizeFuzzTemplate 统一换行为 \r\n:textarea 常传 \n,引擎 CL 重算按 \r\n\r\n 分隔。
func normalizeFuzzTemplate(raw string) string {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	return strings.ReplaceAll(raw, "\n", "\r\n")
}

func (s *Server) createFuzzAttack(w http.ResponseWriter, r *http.Request) {
	var in fuzzCreateRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, fuzzCreateMaxSum))
	if err := dec.Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效")
		return
	}
	if !fuzzModeValid(in.Mode) {
		writeErr(w, http.StatusBadRequest, "未知攻击模式")
		return
	}
	template := normalizeFuzzTemplate(in.TemplateRaw)
	allPositions := ParseFuzzPositions(template)
	// captcha 为保留位置(由验证码策略供给),不计入 payload 位置
	positions := make([]string, 0, len(allPositions))
	for _, p := range allPositions {
		if p == "captcha" {
			continue
		}
		positions = append(positions, p)
	}
	if len(allPositions) == 0 {
		writeErr(w, http.StatusBadRequest, "模板中没有 {{...}} 占位符")
		return
	}
	if _, reserved := in.Payloads["captcha"]; reserved {
		writeErr(w, http.StatusBadRequest, "captcha 为保留位置名,不能作为 payload 位置")
		return
	}
	if len(in.Payloads) != len(positions) {
		writeErr(w, http.StatusBadRequest, "payloads 与模板占位符不一致")
		return
	}
	lens := make([]int, len(positions))
	for i, p := range positions {
		set := in.Payloads[p]
		if len(set) == 0 {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("位置 %q 缺少 payload 集", p))
			return
		}
		for _, v := range set {
			if len(v) > FuzzMaxPayloadLen {
				writeErr(w, http.StatusBadRequest, fmt.Sprintf("位置 %q 存在超过 64KiB 的 payload", p))
				return
			}
		}
		lens[i] = len(set)
	}
	if total := CountFuzzCombos(in.Mode, lens); total > FuzzMaxCombos {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("组合总数 %d 超过上限 %d", total, FuzzMaxCombos))
		return
	}
	sess, err := s.newFuzzSession(fuzzOpts{
		templateRaw:   template,
		mode:          in.Mode,
		sets:          in.Payloads,
		concurrency:   in.Concurrency,
		recordTraffic: in.RecordTraffic,
		captcha:       in.Captcha.toConfig(),
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.fuzzReg().add(sess)
	go s.runFuzz(sess) // 攻击后台执行,handler 立即返回
	writeJSON(w, http.StatusOK, map[string]any{"attack_id": sess.id, "total": sess.total})
}

func (s *Server) listFuzzAttacks(w http.ResponseWriter, r *http.Request) {
	out := []fuzzSummaryDto{}
	for _, sess := range s.fuzzReg().list() {
		out = append(out, sess.summary())
	}
	writeJSON(w, http.StatusOK, out)
}

type fuzzSummaryDto struct {
	AttackID    string    `json:"attack_id"`
	Mode        FuzzMode  `json:"mode"`
	Total       int       `json:"total"`
	Done        bool      `json:"done"`
	ResultCount int       `json:"result_count"`
	Dropped     int       `json:"dropped"`
	CreatedAt   time.Time `json:"created_at"`
}

func (sess *fuzzSession) summary() fuzzSummaryDto {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return fuzzSummaryDto{
		AttackID: sess.id, Mode: sess.opts.mode, Total: sess.total,
		Done: sess.done, ResultCount: len(sess.results), Dropped: sess.dropped,
		CreatedAt: sess.createdAt,
	}
}

func (s *Server) getFuzzAttack(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.fuzzReg().get(fuzzPathID(r))
	if !ok {
		writeErr(w, http.StatusNotFound, "未知攻击会话")
		return
	}
	sum := sess.summary()
	results := sess.snapshotResults()
	writeJSON(w, http.StatusOK, map[string]any{
		"attack_id":    sum.AttackID,
		"mode":         sum.Mode,
		"total":        sum.Total,
		"done":         sum.Done,
		"result_count": sum.ResultCount,
		"dropped":      sum.Dropped,
		"created_at":   sum.CreatedAt,
		"results":      results,
	})
}

func (s *Server) stopFuzzAttack(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.fuzzReg().get(fuzzPathID(r))
	if !ok {
		writeErr(w, http.StatusNotFound, "未知攻击会话")
		return
	}
	sess.Stop()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// streamFuzzAttack SSE:连接即发 snapshot(全量结果),之后 result(增量数组)/
// done;15s keepalive;断连即退订。
func (s *Server) streamFuzzAttack(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.fuzzReg().get(fuzzPathID(r))
	if !ok {
		writeErr(w, http.StatusNotFound, "未知攻击会话")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "当前连接不支持流式响应")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	sendEvent := func(event string, data any) bool {
		payload, err := json.Marshal(data)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, payload); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	snapshot := sess.snapshotResults()
	if !sendEvent("snapshot", snapshot) {
		return
	}
	sent := len(snapshot)

	sub, cancel := sess.subscribe()
	defer cancel()
	// 连接时已完成的会话不会再有 notify:立即补发 done,否则前端永远显示进行中。
	if sess.isDone() {
		_ = sendEvent("done", map[string]any{"sent": len(sess.snapshotResults()), "dropped": sess.droppedLoad()})
		return
	}
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case _, ok := <-sub:
			if !ok {
				return
			}
			results := sess.snapshotResults()
			if sent < len(results) {
				if !sendEvent("result", results[sent:]) {
					return
				}
				sent = len(results)
			}
			if sess.isDone() {
				_ = sendEvent("done", map[string]any{"sent": sent, "dropped": sess.droppedLoad()})
				return
			}
		case <-keepalive.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
