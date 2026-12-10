package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"time"

	"github.com/Quneice/CTF-PEA/traffic"
)

// HTTP 拦截（Burp 式）端点：状态/规则、挂起队列、决策、SSE 推送、CA 下载与安装。
// 与工具调用「拦截审批」(/api/intercept*) 完全独立。

// interceptState GET 返回状态，PUT 更新开关/规则/超时。
func (s *Server) httpInterceptState(w http.ResponseWriter, r *http.Request) {
	tr := s.m.Traffic()
	if tr == nil || tr.Intercept() == nil {
		writeInterceptError(w, 503, "流量捕获未启用，拦截功能不可用")
		return
	}
	ic := tr.Intercept()
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, 200, ic.State())
	case http.MethodPut:
		var body struct {
			Enabled        bool                    `json:"enabled"`
			Rules          []traffic.InterceptRule `json:"rules"`
			TimeoutSeconds int                     `json:"timeout_seconds"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeInterceptError(w, 400, "请求体不是合法 JSON: "+err.Error())
			return
		}
		if body.TimeoutSeconds < 0 || body.TimeoutSeconds > 3600 {
			writeInterceptError(w, 400, "timeout_seconds 取值范围 1-3600（0 表示保留当前值）")
			return
		}
		ic.SetConfig(body.Enabled, body.Rules, body.TimeoutSeconds)
		writeJSON(w, 200, ic.State())
	default:
		writeInterceptError(w, 405, "仅支持 GET/PUT")
	}
}

// interceptPending GET 返回挂起队列（含 raw 报文）。
func (s *Server) httpInterceptPending(w http.ResponseWriter, r *http.Request) {
	ic, ok := interceptOf(s)
	if !ok {
		writeInterceptError(w, 503, "流量捕获未启用，拦截功能不可用")
		return
	}
	writeJSON(w, 200, ic.PendingSnapshot())
}

// interceptPendingStream SSE：连接即发全量快照，之后入队/出队时推送最新快照。
func (s *Server) httpInterceptPendingStream(w http.ResponseWriter, r *http.Request) {
	ic, ok := interceptOf(s)
	if !ok {
		writeInterceptError(w, 503, "流量捕获未启用，拦截功能不可用")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeInterceptError(w, 500, "当前连接不支持流式响应")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch, cancel := ic.Subscribe()
	defer cancel()

	send := func() bool {
		data, err := json.Marshal(ic.PendingSnapshot())
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "event: pending\ndata: %s\n\n", data); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if !send() {
		return
	}
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case _, ok := <-ch:
			if !ok {
				return
			}
			if !send() {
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

// interceptDecide POST 对挂起项决策：{"action":"forward|forward_modified|drop","raw":"..."}。
func (s *Server) httpInterceptDecide(w http.ResponseWriter, r *http.Request) {
	ic, ok := interceptOf(s)
	if !ok {
		writeInterceptError(w, 503, "流量捕获未启用，拦截功能不可用")
		return
	}
	var body struct {
		Action string `json:"action"`
		Raw    string `json:"raw"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeInterceptError(w, 400, "请求体不是合法 JSON: "+err.Error())
		return
	}
	id := r.PathValue("id")
	if id == "" {
		id = r.URL.Query().Get("id")
	}
	if id == "" {
		writeInterceptError(w, 400, "缺少挂起项 id")
		return
	}
	if err := ic.Decide(id, body.Action, []byte(body.Raw)); err != nil {
		// 未知 id = 条目已消失(404,客户端刷新队列);其余为请求本身的问题(400)。
		if errors.Is(err, traffic.ErrUnknownPending) {
			writeInterceptError(w, http.StatusNotFound, err.Error())
		} else {
			writeInterceptError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// trafficCADownload GET 下载 MITM CA 证书（PEM）。
func (s *Server) trafficCADownload(w http.ResponseWriter, r *http.Request) {
	cert := s.m.ProxyCACert()
	if cert == "" {
		writeInterceptError(w, 400, "流量捕获未开启，无 CA 证书可下载")
		return
	}
	data, err := os.ReadFile(cert)
	if err != nil {
		writeInterceptError(w, 404, "CA 证书文件不存在: "+err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/x-x509-ca-cert")
	w.Header().Set("Content-Disposition", `attachment; filename="ctf-pentest-ca.pem"`)
	_, _ = w.Write(data)
}

// trafficCAInstall POST 将 MITM CA 安装到当前用户 Root 证书库（仅 Windows，certutil，无需管理员）。
func (s *Server) trafficCAInstall(w http.ResponseWriter, r *http.Request) {
	if runtime.GOOS != "windows" {
		writeInterceptError(w, 400, "CA 自动安装仅支持 Windows；其他平台请手动信任 CA")
		return
	}
	cert := s.m.ProxyCACert()
	if cert == "" {
		writeInterceptError(w, 400, "流量捕获未开启，无 CA 证书可安装")
		return
	}
	out, err := exec.Command("certutil", "-user", "-addstore", "-f", "Root", cert).CombinedOutput()
	if err != nil {
		writeInterceptError(w, 500, "certutil 安装失败: "+string(out))
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "output": string(out)})
}

func interceptOf(s *Server) (*traffic.HttpIntercept, bool) {
	tr := s.m.Traffic()
	if tr == nil {
		return nil, false
	}
	ic := tr.Intercept()
	if ic == nil {
		return nil, false
	}
	return ic, true
}

func writeInterceptError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}
