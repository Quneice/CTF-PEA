package tunproxy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestPrivateJSONRoundTrip(t *testing.T) {
	dir := t.TempDir()
	reqPath := filepath.Join(dir, "nested", "helper-request.json")
	req := HelperRequest{
		MihomoPath:            "C:/bin/mihomo.exe",
		ConfigPath:            "C:/data/tun/config.yaml",
		DataDir:               "C:/data/tun",
		Token:                 "tok-123",
		ControllerAddr:        "127.0.0.1:19090",
		ControllerSecret:      "sec-456",
		DNSListenAddr:         "127.0.0.1:1053",
		ParentPID:             4242,
		StartupTimeoutSeconds: 20,
	}
	if err := WritePrivateJSON(reqPath, req); err != nil {
		t.Fatalf("WritePrivateJSON: %v", err)
	}
	var got HelperRequest
	if err := ReadPrivateJSON(reqPath, &got); err != nil {
		t.Fatalf("ReadPrivateJSON: %v", err)
	}
	if got != req {
		t.Fatalf("roundtrip = %+v, want %+v", got, req)
	}
	// overwrite without leaving temp files
	req.ParentPID = 99
	if err := WritePrivateJSON(reqPath, req); err != nil {
		t.Fatal(err)
	}
	got = HelperRequest{}
	if err := ReadPrivateJSON(reqPath, &got); err != nil || got.ParentPID != 99 {
		t.Fatalf("overwrite = %+v, %v", got, err)
	}
	entries, err := os.ReadDir(filepath.Dir(reqPath))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "helper-request.json" {
		t.Fatalf("leftover temp files: %v", entries)
	}
	if err := ReadPrivateJSON(filepath.Join(dir, "missing.json"), &got); err == nil {
		t.Fatal("expected error for missing file")
	}
	if err := RemoveFile(reqPath); err != nil {
		t.Fatal(err)
	}
	if err := RemoveFile(reqPath); err != nil {
		t.Fatalf("RemoveFile must be idempotent: %v", err)
	}
}

func TestPrivateJSONMode(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "private", "state.json")
	st := HelperState{Port: 1234, Token: "tok", State: StateActive, MihomoPID: 5}
	if err := WritePrivateJSON(path, st); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		fi, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if perm := fi.Mode().Perm(); perm != 0o600 {
			t.Fatalf("file perm = %o, want 600", perm)
		}
		di, err := os.Stat(filepath.Dir(path))
		if err != nil {
			t.Fatal(err)
		}
		if perm := di.Mode().Perm(); perm != 0o700 {
			t.Fatalf("dir perm = %o, want 700", perm)
		}
	}
}

func TestHelperStateNoSecretLeak(t *testing.T) {
	st := HelperState{
		Port: 1234, Token: "tok", HelperPID: 7, MihomoPID: 8,
		DNSAddr: "127.0.0.1:1053", State: StateActive, TUNVerified: true,
		UpdatedAt: time.Unix(0, 0).UTC(),
	}
	b, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, key := range []string{`"port"`, `"token"`, `"helper_pid"`, `"mihomo_pid"`, `"dns_addr"`, `"state"`, `"tun_verified"`} {
		if !strings.Contains(s, key) {
			t.Errorf("HelperState JSON missing %s: %s", key, s)
		}
	}
	if strings.Contains(s, "password") || strings.Contains(s, "secret") {
		t.Fatalf("unexpected secret-like field: %s", s)
	}
}
