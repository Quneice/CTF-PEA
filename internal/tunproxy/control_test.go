package tunproxy

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type fakeControlBackend struct {
	mu         sync.Mutex
	status     ControlStatus
	selected   string
	syncedPath string
	shutdowns  int
	selectErr  error
}

func (f *fakeControlBackend) Status() ControlStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status
}
func (f *fakeControlBackend) Select(_ context.Context, node string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.selectErr != nil {
		return f.selectErr
	}
	f.selected = node
	return nil
}
func (f *fakeControlBackend) Sync(_ context.Context, path string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.syncedPath = path
	return nil
}
func (f *fakeControlBackend) Shutdown() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shutdowns++
}

func TestControlHandlerRequiresToken(t *testing.T) {
	backend := &fakeControlBackend{status: ControlStatus{State: StateActive, MihomoPID: 11}}
	h := NewControlHandler("secret-token", backend)

	for _, auth := range []string{"", "Bearer wrong", "Basic secret-token"} {
		req := httptest.NewRequest(http.MethodGet, "/status", nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "unauthorized") {
			t.Fatalf("auth %q: status=%d body=%s", auth, w.Code, w.Body.String())
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/status", nil)
	req.Header.Set("Authorization", "Bearer secret-token")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"state":"active"`) {
		t.Fatalf("authorized status: %d %s", w.Code, w.Body.String())
	}
}

func TestControlClientRoundTrip(t *testing.T) {
	backend := &fakeControlBackend{
		status: ControlStatus{State: StateActive, MihomoPID: 21, HelperPID: 22, DNSAddr: "127.0.0.1:1053", MihomoVersion: "1.19.14", TUNVerified: true},
	}
	srv := httptest.NewServer(NewControlHandler("tok", backend))
	defer srv.Close()
	client := NewControlClient(srv.URL, "tok")
	ctx := context.Background()

	st, err := client.Status(ctx)
	if err != nil || st != backend.status {
		t.Fatalf("Status = %+v, %v", st, err)
	}
	if err := client.Select(ctx, "ctfp-b"); err != nil {
		t.Fatal(err)
	}
	if err := client.Sync(ctx, "/data/tun/config.yaml"); err != nil {
		t.Fatal(err)
	}
	if err := client.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	if backend.selected != "ctfp-b" || backend.syncedPath != "/data/tun/config.yaml" || backend.shutdowns != 1 {
		t.Fatalf("backend state = %+v", backend)
	}
}

func TestControlClientServerError(t *testing.T) {
	backend := &fakeControlBackend{selectErr: errors.New("boom")}
	srv := httptest.NewServer(NewControlHandler("tok", backend))
	defer srv.Close()
	client := NewControlClient(srv.URL, "tok")
	err := client.Select(context.Background(), "ctfp-a")
	if err == nil || !strings.Contains(err.Error(), "502") || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("err = %v, want 502 with backend error", err)
	}
}

func TestControlHandlerBadJSON(t *testing.T) {
	backend := &fakeControlBackend{}
	h := NewControlHandler("tok", backend)
	for _, path := range []string{"/select", "/sync"} {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader("{"))
		req.Header.Set("Authorization", "Bearer tok")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s: status=%d body=%s", path, w.Code, w.Body.String())
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/select", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer tok")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("empty node: status=%d body=%s", w.Code, w.Body.String())
	}
}
