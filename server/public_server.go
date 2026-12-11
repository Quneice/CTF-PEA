package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/db"
)

// Public-server configuration. It is the default SSH/callback host for tools
// that need a public relay (FRP, JNDI/reverse shell, future callback tools).
// Values are stored in the normal settings table; secrets are never echoed back
// to the UI (only ssh_password_set).
const (
	settingPublicServerHost    = "public_server_host"
	settingPublicServerSSHPort = "public_server_ssh_port"
	settingPublicServerSSHUser = "public_server_ssh_user"
	settingPublicServerSSHPass = "public_server_ssh_password"
	settingPublicServerDomain  = "public_server_domain"
	settingPublicServerLabel   = "public_server_label"
	defaultPublicServerSSHPort = 22
)

type publicServerConfig struct {
	Host        string `json:"host"`
	SSHPort     int    `json:"ssh_port"`
	SSHUser     string `json:"ssh_user"`
	SSHPassword string `json:"-"`
	Domain      string `json:"domain"`
	Label       string `json:"label"`
}

func (c publicServerConfig) usable() bool {
	return strings.TrimSpace(c.Host) != ""
}

func (c publicServerConfig) configured() bool {
	return c.usable() && strings.TrimSpace(c.SSHUser) != "" && c.SSHPassword != ""
}

func publicServerConfigFromDB(pg *db.DB) publicServerConfig {
	cfg := publicServerConfig{SSHPort: defaultPublicServerSSHPort}
	if pg == nil {
		return cfg
	}
	get := func(key string) string {
		v, _, _ := pg.GetSetting(key)
		return strings.TrimSpace(v)
	}
	cfg.Host = get(settingPublicServerHost)
	cfg.SSHUser = get(settingPublicServerSSHUser)
	cfg.SSHPassword = get(settingPublicServerSSHPass)
	cfg.Domain = get(settingPublicServerDomain)
	cfg.Label = get(settingPublicServerLabel)
	if v := get(settingPublicServerSSHPort); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 65535 {
			cfg.SSHPort = n
		}
	}
	return cfg
}

// publicServerPayload is the GET/PUT response. The password is represented only
// by ssh_password_set so the UI can show "configured" without echoing it.
func (s *Server) publicServerPayload() map[string]any {
	cfg := publicServerConfigFromDB(s.m.pg)
	return map[string]any{
		"configured":       cfg.configured(),
		"host":             cfg.Host,
		"ssh_port":         cfg.SSHPort,
		"ssh_user":         cfg.SSHUser,
		"ssh_password_set": cfg.SSHPassword != "",
		"domain":           cfg.Domain,
		"label":            cfg.Label,
	}
}

func normalizePublicHost(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if u, err := url.Parse(raw); err == nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") {
		raw = u.Host
	}
	return strings.TrimSuffix(strings.TrimSpace(raw), "/")
}

func (s *Server) getPublicServerSettings(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	writeJSON(w, http.StatusOK, s.publicServerPayload())
}

func (s *Server) putPublicServerSettings(w http.ResponseWriter, r *http.Request) {
	if s.m == nil || s.m.pg == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	var req struct {
		Host        *string `json:"host"`
		SSHPort     *int    `json:"ssh_port"`
		SSHUser     *string `json:"ssh_user"`
		SSHPassword *string `json:"ssh_password"` // null/omitted=keep; ""=clear
		Domain      *string `json:"domain"`
		Label       *string `json:"label"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求体无效: "+err.Error())
		return
	}
	if req.Host != nil {
		host := normalizePublicHost(*req.Host)
		if strings.ContainsAny(host, " \t\r\n/") {
			writeErr(w, http.StatusBadRequest, "公网服务器地址不能包含空格或路径")
			return
		}
		if err := s.m.pg.SetSetting(settingPublicServerHost, host); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if req.SSHPort != nil {
		port := *req.SSHPort
		if port <= 0 {
			port = defaultPublicServerSSHPort
		}
		if port > 65535 {
			writeErr(w, http.StatusBadRequest, "SSH 端口必须在 1-65535 之间")
			return
		}
		if err := s.m.pg.SetSetting(settingPublicServerSSHPort, strconv.Itoa(port)); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if req.SSHUser != nil {
		if err := s.m.pg.SetSetting(settingPublicServerSSHUser, strings.TrimSpace(*req.SSHUser)); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if req.SSHPassword != nil {
		if err := s.m.pg.SetSetting(settingPublicServerSSHPass, *req.SSHPassword); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if req.Domain != nil {
		if err := s.m.pg.SetSetting(settingPublicServerDomain, normalizePublicHost(*req.Domain)); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if req.Label != nil {
		if err := s.m.pg.SetSetting(settingPublicServerLabel, strings.TrimSpace(*req.Label)); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, s.publicServerPayload())
}

// ---- default injection ----

// publicServerToolFields lists the public-server-backed parameters each known
// GUI-run tool accepts. MCP tools are wrapped by their input schema instead, so
// future tools with ssh_host/lhost/server_addr work without editing this map;
// this map only covers the manual /tools/{id}/run proxy.
var publicServerToolFields = map[string][]string{
	"pentest.tunnel.frp":      {"ssh_host", "ssh_port", "ssh_user", "ssh_pass", "server_addr", "custom_domain"},
	"pentest.tunnel.listener": {"ssh_host", "ssh_port", "ssh_user", "ssh_pass"},
	"web.jndi":                {"ssh_host", "ssh_port", "ssh_user", "ssh_pass", "lhost"},
}

// allPublicServerFields is also used as a fallback for future GUI tools: if a
// run body carries any relay field, defaults are injected for all of them.
var allPublicServerFields = []string{"ssh_host", "ssh_port", "ssh_user", "ssh_pass", "server_addr", "lhost", "custom_domain"}

func hasPublicServerField(params map[string]any) bool {
	for _, name := range allPublicServerFields {
		if _, ok := params[name]; ok {
			return true
		}
	}
	return false
}

func publicServerFieldSet(names []string) map[string]bool {
	out := make(map[string]bool, len(names))
	for _, n := range names {
		out[n] = true
	}
	return out
}

func schemaFieldSet(schema map[string]any) map[string]bool {
	props, _ := schema["properties"].(map[string]any)
	if len(props) == 0 {
		return nil
	}
	out := make(map[string]bool, len(props))
	for k := range props {
		out[k] = true
	}
	return out
}

func (c publicServerConfig) applyParams(params map[string]any, fields map[string]bool) {
	if !c.usable() || params == nil || len(fields) == 0 {
		return
	}
	setString := func(name, value string) {
		if value == "" || !fields[name] {
			return
		}
		if cur, ok := params[name]; ok {
			if s, ok := cur.(string); ok && strings.TrimSpace(s) != "" {
				return
			}
		}
		params[name] = value
	}
	setString("ssh_host", c.Host)
	setString("ssh_user", c.SSHUser)
	setString("ssh_pass", c.SSHPassword)
	setString("server_addr", c.Host)
	setString("lhost", c.Host)
	if fields["ssh_port"] && c.SSHPort > 0 {
		cur, ok := params["ssh_port"]
		missing := !ok || cur == nil
		asInt := 0
		switch v := cur.(type) {
		case float64:
			asInt = int(v)
		case int:
			asInt = v
		case int64:
			asInt = int(v)
		case json.Number:
			if n, err := v.Int64(); err == nil {
				asInt = int(n)
			}
		case string:
			if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
				asInt = n
			}
		}
		// The GUI form submits its schema default 22 even when untouched; treat
		// that as "not configured" when the public server uses another port.
		if missing || asInt == 0 || (asInt == defaultPublicServerSSHPort && c.SSHPort != defaultPublicServerSSHPort) {
			params["ssh_port"] = c.SSHPort
		}
	}
	if fields["custom_domain"] && c.Domain != "" {
		proxyType := strings.ToLower(strings.TrimSpace(fmt.Sprint(params["proxy_type"])))
		if proxyType == "http" || proxyType == "https" {
			setString("custom_domain", c.Domain)
		}
	}
}

// publicServerDefaultTool wraps an MCP tool so missing/blank relay parameters
// are filled from the public-server settings. It is transparent otherwise.
type publicServerDefaultTool struct {
	actool.CoreTool
	cfg    publicServerConfig
	fields map[string]bool
}

func (t *publicServerDefaultTool) Call(ctx context.Context, input json.RawMessage, tc *actool.ToolContext) (actool.Result, error) {
	var params map[string]any
	if err := json.Unmarshal(input, &params); err == nil {
		t.cfg.applyParams(params, t.fields)
		if b, err := json.Marshal(params); err == nil {
			input = b
		}
	}
	return t.CoreTool.Call(ctx, input, tc)
}

func wrapPublicServerTools(tools []actool.CoreTool, cfg publicServerConfig) []actool.CoreTool {
	if !cfg.configured() {
		return tools
	}
	out := make([]actool.CoreTool, 0, len(tools))
	for _, t := range tools {
		fields := schemaFieldSet(t.InputSchema())
		if fields["ssh_host"] || fields["lhost"] || fields["server_addr"] {
			out = append(out, &publicServerDefaultTool{CoreTool: t, cfg: cfg, fields: fields})
			continue
		}
		out = append(out, t)
	}
	return out
}
