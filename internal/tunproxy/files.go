package tunproxy

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// HelperState is published by the elevated helper (0600) and read by the app
// to discover the control port/token and live state.
type HelperState struct {
	Port          int       `json:"port"`
	Token         string    `json:"token"`
	MihomoPID     int       `json:"mihomo_pid"`
	HelperPID     int       `json:"helper_pid"`
	DNSAddr       string    `json:"dns_addr"`
	State         State     `json:"state"`
	ErrorCode     string    `json:"error_code,omitempty"`
	Error         string    `json:"error,omitempty"`
	MihomoVersion string    `json:"mihomo_version,omitempty"`
	TUNVerified   bool      `json:"tun_verified"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// HelperRequest is written by the app before UAC launch and consumed once by
// the elevated helper (0600, deleted after read).
type HelperRequest struct {
	MihomoPath            string `json:"mihomo_path"`
	ConfigPath            string `json:"config_path"`
	DataDir               string `json:"data_dir"`
	Token                 string `json:"token"`
	ControllerAddr        string `json:"controller_addr"`
	ControllerSecret      string `json:"controller_secret"`
	DNSListenAddr         string `json:"dns_listen_addr"`
	ParentPID             int    `json:"parent_pid"`
	StartupTimeoutSeconds int    `json:"startup_timeout_seconds"`
}

// WritePrivateJSON atomically writes 0600 JSON inside a 0700 directory.
func WritePrivateJSON(path string, v any) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".private-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil && !os.IsPermission(err) {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	if err := os.Chmod(path, 0o600); err != nil && !os.IsPermission(err) {
		return err
	}
	return nil
}

// ReadPrivateJSON decodes a JSON file produced by WritePrivateJSON.
func ReadPrivateJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("decode %s: %w", filepath.Base(path), err)
	}
	return nil
}

// RemoveFile removes path, treating a missing file as success.
func RemoveFile(path string) error {
	err := os.Remove(path)
	if err != nil && os.IsNotExist(err) {
		return nil
	}
	return err
}
