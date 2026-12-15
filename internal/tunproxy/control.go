package tunproxy

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ControlStatus is the /status payload served by the elevated helper.
type ControlStatus struct {
	State         State  `json:"state"`
	ErrorCode     string `json:"error_code,omitempty"`
	Error         string `json:"error,omitempty"`
	DNSAddr       string `json:"dns_addr,omitempty"`
	MihomoVersion string `json:"mihomo_version,omitempty"`
	MihomoPID     int    `json:"mihomo_pid"`
	HelperPID     int    `json:"helper_pid"`
	TUNVerified   bool   `json:"tun_verified"`
}

// Control is the app-side handle to the elevated helper.
type Control interface {
	Status(ctx context.Context) (ControlStatus, error)
	Select(ctx context.Context, node string) error
	Sync(ctx context.Context, configPath string) error
	Shutdown(ctx context.Context) error
}

// ControlBackend is implemented by the elevated helper runtime.
type ControlBackend interface {
	Status() ControlStatus
	Select(ctx context.Context, node string) error
	Sync(ctx context.Context, configPath string) error
	Shutdown()
}

// ControlClient talks to the helper's loopback HTTP control service.
type ControlClient struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

// NewControlClient builds a helper control client with a sane timeout.
func NewControlClient(baseURL, token string) *ControlClient {
	return &ControlClient{
		BaseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		Token:   token,
		HTTP:    &http.Client{Timeout: 15 * time.Second},
	}
}

func (c *ControlClient) do(ctx context.Context, method, path string, body any, out any) error {
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, rdr)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	hc := c.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("helper %s: status %d: %s", path, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("helper %s: decode: %w", path, err)
		}
	}
	return nil
}

func (c *ControlClient) Status(ctx context.Context) (ControlStatus, error) {
	var out ControlStatus
	err := c.do(ctx, http.MethodGet, "/status", nil, &out)
	return out, err
}

func (c *ControlClient) Select(ctx context.Context, node string) error {
	return c.do(ctx, http.MethodPost, "/select", map[string]string{"node": node}, nil)
}

func (c *ControlClient) Sync(ctx context.Context, configPath string) error {
	return c.do(ctx, http.MethodPost, "/sync", map[string]string{"config_path": configPath}, nil)
}

func (c *ControlClient) Shutdown(ctx context.Context) error {
	return c.do(ctx, http.MethodPost, "/shutdown", nil, nil)
}

func writeControlJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// NewControlHandler serves the helper control protocol on loopback. Every
// route requires Authorization: Bearer <token>.
func NewControlHandler(token string, backend ControlBackend) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		writeControlJSON(w, http.StatusOK, backend.Status())
	})
	mux.HandleFunc("POST /select", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Node string `json:"node"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&body); err != nil {
			writeControlJSON(w, http.StatusBadRequest, map[string]string{"error": "bad json"})
			return
		}
		if strings.TrimSpace(body.Node) == "" {
			writeControlJSON(w, http.StatusBadRequest, map[string]string{"error": "node required"})
			return
		}
		if err := backend.Select(r.Context(), body.Node); err != nil {
			writeControlJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeControlJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /sync", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ConfigPath string `json:"config_path"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&body); err != nil {
			writeControlJSON(w, http.StatusBadRequest, map[string]string{"error": "bad json"})
			return
		}
		if strings.TrimSpace(body.ConfigPath) == "" {
			writeControlJSON(w, http.StatusBadRequest, map[string]string{"error": "config_path required"})
			return
		}
		if err := backend.Sync(r.Context(), body.ConfigPath); err != nil {
			writeControlJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeControlJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /shutdown", func(w http.ResponseWriter, r *http.Request) {
		backend.Shutdown()
		writeControlJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			writeControlJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		mux.ServeHTTP(w, r)
	})
}
