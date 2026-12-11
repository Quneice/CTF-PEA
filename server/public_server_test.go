package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func TestPublicServerSettingsRoundTrip(t *testing.T) {
	s, _, _ := newPhaseSeedServer(t)
	body := `{"host":"https://203.0.113.9/","ssh_port":2222,"ssh_user":"root","ssh_password":"s3cret","domain":"frp.example.com","label":"edge"}`
	rec := httptest.NewRecorder()
	s.putPublicServerSettings(rec, httptest.NewRequest(http.MethodPut, "/api/settings/public-server", strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("put status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["host"] != "203.0.113.9" || got["ssh_port"] != float64(2222) || got["configured"] != true || got["ssh_password_set"] != true {
		t.Fatalf("payload = %#v", got)
	}
	if _, leaked := got["ssh_password"]; leaked {
		t.Fatal("password must never be echoed")
	}

	// null/omitted password keeps the stored one
	rec = httptest.NewRecorder()
	s.putPublicServerSettings(rec, httptest.NewRequest(http.MethodPut, "/api/settings/public-server", strings.NewReader(`{"ssh_user":"ubuntu"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("second put status=%d", rec.Code)
	}
	cfg := publicServerConfigFromDB(s.m.pg)
	if cfg.SSHPassword != "s3cret" || cfg.SSHUser != "ubuntu" {
		t.Fatalf("config after update = %+v", cfg)
	}

	// explicit empty string clears
	rec = httptest.NewRecorder()
	s.putPublicServerSettings(rec, httptest.NewRequest(http.MethodPut, "/api/settings/public-server", strings.NewReader(`{"ssh_password":""}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("clear put status=%d", rec.Code)
	}
	if cfg := publicServerConfigFromDB(s.m.pg); cfg.SSHPassword != "" {
		t.Fatalf("password should be cleared: %+v", cfg)
	}
}

func TestPublicServerApplyParams(t *testing.T) {
	cfg := publicServerConfig{
		Host: "203.0.113.9", SSHPort: 2222, SSHUser: "root", SSHPassword: "pw", Domain: "frp.example.com",
	}
	fields := publicServerFieldSet([]string{"ssh_host", "ssh_port", "ssh_user", "ssh_pass", "lhost", "server_addr", "custom_domain"})
	params := map[string]any{
		"ssh_host": "", "ssh_user": "", "ssh_pass": "", "ssh_port": float64(22),
		"lhost": "", "server_addr": "", "custom_domain": "", "proxy_type": "https",
	}
	cfg.applyParams(params, fields)
	for key, want := range map[string]any{
		"ssh_host": "203.0.113.9", "ssh_port": 2222, "ssh_user": "root", "ssh_pass": "pw",
		"lhost": "203.0.113.9", "server_addr": "203.0.113.9", "custom_domain": "frp.example.com",
	} {
		if params[key] != want {
			t.Fatalf("%s = %#v, want %#v (all=%#v)", key, params[key], want, params)
		}
	}

	explicit := map[string]any{"ssh_host": "10.0.0.1", "ssh_port": float64(2200), "ssh_user": "ops", "ssh_pass": "other"}
	cfg.applyParams(explicit, fields)
	if explicit["ssh_host"] != "10.0.0.1" || explicit["ssh_port"] != float64(2200) || explicit["ssh_user"] != "ops" || explicit["ssh_pass"] != "other" {
		t.Fatalf("explicit values overwritten: %#v", explicit)
	}
}

func TestWrapPublicServerMCPTool(t *testing.T) {
	cfg := publicServerConfig{Host: "203.0.113.9", SSHPort: 2222, SSHUser: "root", SSHPassword: "pw"}
	var got map[string]any
	inner := actool.Build(actool.Spec{
		Name:        "mcp__fake__pentest_frp",
		Description: "frp",
		Schema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"ssh_host": map[string]any{"type": "string"},
				"ssh_port": map[string]any{"type": "number"},
				"ssh_user": map[string]any{"type": "string"},
				"ssh_pass": map[string]any{"type": "string"},
			},
		},
		Run: func(_ context.Context, input json.RawMessage, _ *actool.ToolContext) (actool.Result, error) {
			return actool.Result{}, json.Unmarshal(input, &got)
		},
	})
	wrapped := wrapPublicServerTools([]actool.CoreTool{inner}, cfg)
	if len(wrapped) != 1 {
		t.Fatalf("wrapped len=%d", len(wrapped))
	}
	if _, err := wrapped[0].Call(context.Background(), json.RawMessage(`{"ssh_host":"","ssh_port":22}`), nil); err != nil {
		t.Fatal(err)
	}
	if got["ssh_host"] != "203.0.113.9" || got["ssh_port"] != float64(2222) || got["ssh_user"] != "root" || got["ssh_pass"] != "pw" {
		t.Fatalf("injected params = %#v", got)
	}
}

func TestInjectPublicServerRun(t *testing.T) {
	s, _, _ := newPhaseSeedServer(t)
	for k, v := range map[string]string{
		settingPublicServerHost:    "203.0.113.9",
		settingPublicServerSSHPort: "2222",
		settingPublicServerSSHUser: "root",
		settingPublicServerSSHPass: "pw",
		settingPublicServerDomain:  "frp.example.com",
	} {
		if err := s.m.pg.SetSetting(k, v); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(http.MethodPost,
		"/api/pentest-tools/tools/pentest.tunnel.frp/run",
		strings.NewReader(`{"params":{"ssh_host":"","ssh_port":22,"proxy_type":"http","custom_domain":""}}`))
	s.injectPublicServerRun(req)
	body, err := io.ReadAll(req.Body)
	if err != nil {
		t.Fatal(err)
	}
	var payload struct {
		Params map[string]any `json:"params"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Params["ssh_host"] != "203.0.113.9" || payload.Params["ssh_port"] != float64(2222) ||
		payload.Params["ssh_user"] != "root" || payload.Params["ssh_pass"] != "pw" ||
		payload.Params["custom_domain"] != "frp.example.com" {
		t.Fatalf("injected params = %#v", payload.Params)
	}
}
