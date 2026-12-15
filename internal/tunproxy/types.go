// Package tunproxy contains the pure logic for the managed-mihomo TUN
// transparent proxy: config rendering, binary discovery, helper control files
// and protocol. See docs/superpowers/specs/2026-12-15-tun-transparent-proxy-design.md.
package tunproxy

import (
	"errors"
	"fmt"
	"time"
)

// State is the TUN lifecycle state exposed through the status API.
type State string

const (
	StateDisabled    State = "disabled"
	StateEnabling    State = "enabling"
	StateActive      State = "active"
	StateError       State = "error"
	StateUnsupported State = "unsupported"
)

// Stable, machine-readable error codes shared with the frontend and helper.
const (
	CodeUnsupportedPlatform         = "unsupported_platform"
	CodeMihomoMissing               = "mihomo_missing"
	CodeWintunMissing               = "wintun_missing"
	CodeMihomoInvalid               = "mihomo_invalid"
	CodeNoUpstreamProxy             = "no_upstream_proxy"
	CodeLocalProxyProcessUnresolved = "local_proxy_process_unresolved"
	CodeStaleTunHelper              = "stale_tun_helper"
	CodeElevationCancelled          = "elevation_cancelled"
	CodeHelperFailed                = "helper_failed"
	CodeStartupTimeout              = "startup_timeout"
	CodeTunSetupFailed              = "tun_setup_failed"
	CodeMihomoExited                = "mihomo_exited"
	CodeMihomoReloadFailed          = "mihomo_reload_failed"
	CodeMihomoSelectFailed          = "mihomo_select_failed"
	CodeTunActiveRequiresProxy      = "tun_active_requires_proxy"
	CodeTunErrorRequiresDisable     = "tun_error_requires_disable"
)

// Error is a typed TUN error carrying a stable code.
type Error struct {
	Code    string
	Message string
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}

// Errorf builds a *Error with a formatted message.
func Errorf(code, format string, a ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, a...)}
}

// CodeOf returns the stable code of err, or "" when err is not a *Error.
func CodeOf(err error) string {
	if err == nil {
		return ""
	}
	var te *Error
	if errors.As(err, &te) {
		return te.Code
	}
	return ""
}

// RulesSummary reports how many exemption rules were generated.
type RulesSummary struct {
	ExemptProxyEndpoints  int `json:"exempt_proxy_endpoints"`
	ExemptLocalProxyProcs int `json:"exempt_local_proxy_procs"`
	ExemptLLMHosts        int `json:"exempt_llm_hosts"`
}

// Status is the GET /api/tun/status payload.
type Status struct {
	Supported            bool         `json:"supported"`
	Enabled              bool         `json:"enabled"`
	State                State        `json:"state"`
	ErrorCode            string       `json:"error_code,omitempty"`
	Error                string       `json:"error,omitempty"`
	MihomoPath           string       `json:"mihomo_path,omitempty"`
	MihomoConfiguredPath string       `json:"mihomo_configured_path,omitempty"`
	MihomoVersion        string       `json:"mihomo_version,omitempty"`
	WintunOK             bool         `json:"wintun_ok"`
	HelperPID            int          `json:"helper_pid,omitempty"`
	MihomoPID            int          `json:"mihomo_pid,omitempty"`
	DNSAddr              string       `json:"dns_addr,omitempty"`
	UpstreamProxy        string       `json:"upstream_proxy,omitempty"`
	RulesSummary         RulesSummary `json:"rules_summary"`
	Since                time.Time    `json:"since,omitempty"`
}

// LocalProcess identifies a loopback proxy process that must be exempted from
// TUN via PROCESS-NAME/PROCESS-PATH DIRECT so its own outbound does not loop.
type LocalProcess struct {
	Name string
	Path string
}

// ProxyEndpoint is one upstream proxy entry. Process is required when URL
// points at a loopback address.
type ProxyEndpoint struct {
	ID      string
	URL     string
	Process *LocalProcess
}

// ConfigInput is everything needed to render the mihomo config.
type ConfigInput struct {
	ControllerAddr string
	Secret         string
	DNSListenAddr  string
	ProxyDNS       []string
	DirectDNS      []string
	Pool           []ProxyEndpoint
	ActiveID       string
	LLMHosts       []string
	LLMProxies     []ProxyEndpoint
	Stack          string
}
