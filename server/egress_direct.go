// egress_direct.go —— 代理全部不可用时，用户确认后一键切到直连。
package server

import (
	"errors"
	"net/http"

	"github.com/Quneice/CTF-PEA/internal/tunproxy"
)

func (s *Server) setEgressDirect(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.m == nil {
		writeErr(w, http.StatusServiceUnavailable, "manager unavailable")
		return
	}
	if s.m.TunRequiresProxy() {
		writeTunErr(w, http.StatusConflict, tunproxy.CodeTunActiveRequiresProxy, ErrTunActiveRequiresProxy.Error())
		return
	}
	if err := s.m.activateProxyID("", "manual-direct"); err != nil {
		if errors.Is(err, ErrTunActiveRequiresProxy) {
			writeTunErr(w, http.StatusConflict, tunproxy.CodeTunActiveRequiresProxy, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, maskSecrets(err.Error()))
		return
	}
	s.proxyReconnectSuccess() // 暂停中的代理故障任务可立即恢复
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "direct": true})
}
