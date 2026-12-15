package tunproxy

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMihomoClientVersion(t *testing.T) {
	var gotAuth, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.Method + " " + r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"v1.19.14","meta":true}`))
	}))
	defer srv.Close()
	ver, err := NewMihomoClient(srv.URL, "sec").Version(context.Background())
	if err != nil || ver != "v1.19.14" {
		t.Fatalf("Version = %q, %v", ver, err)
	}
	if gotAuth != "Bearer sec" || gotPath != "GET /version" {
		t.Fatalf("request auth=%q path=%q", gotAuth, gotPath)
	}
}

func TestMihomoClientSelectProxy(t *testing.T) {
	var method, path, auth string
	var body map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path, auth = r.Method, r.URL.Path, r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	if err := NewMihomoClient(srv.URL, "sec").SelectProxy(context.Background(), "CTFP-PROXY", "ctfp-b"); err != nil {
		t.Fatal(err)
	}
	if method != "PUT" || path != "/proxies/CTFP-PROXY" || auth != "Bearer sec" || body["name"] != "ctfp-b" {
		t.Fatalf("request = %s %s auth=%s body=%v", method, path, auth, body)
	}
}

func TestMihomoClientReloadConfig(t *testing.T) {
	var method, rawQuery string
	var body map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, rawQuery = r.Method, r.URL.RawQuery
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	if err := NewMihomoClient(srv.URL, "sec").ReloadConfig(context.Background(), "/data/tun/config.yaml"); err != nil {
		t.Fatal(err)
	}
	if method != "PUT" || rawQuery != "force=true" || body["path"] != "/data/tun/config.yaml" {
		t.Fatalf("request = %s ?%s body=%v", method, rawQuery, body)
	}
}

func TestMihomoClientNon2xxError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "nope", http.StatusInternalServerError)
	}))
	defer srv.Close()
	err := NewMihomoClient(srv.URL, "sec").SelectProxy(context.Background(), "CTFP-PROXY", "x")
	if err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("err = %v", err)
	}
}
