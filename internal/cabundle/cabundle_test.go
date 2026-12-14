package cabundle

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// writeTestCert writes a self-signed PEM certificate and returns its path.
func writeTestCert(t *testing.T, dir, name, cn string) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(time.Now().UnixNano()),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
		IsCA:                  true,
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatalf("write cert: %v", err)
	}
	return path
}

func certCount(t *testing.T, path string) int {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read bundle: %v", err)
	}
	n := 0
	for block, rest := pem.Decode(raw); block != nil; block, rest = pem.Decode(rest) {
		if block.Type == "CERTIFICATE" {
			n++
		}
	}
	return n
}

func TestBuildMergesSystemAndMITMCA(t *testing.T) {
	dir := t.TempDir()
	system := writeTestCert(t, dir, "system.pem", "system-root")
	mitm := writeTestCert(t, dir, "mitm.pem", "mitm-ca")

	out, err := Build(Options{
		MITMCAPath:       mitm,
		OutDir:           filepath.Join(dir, "_ca"),
		SystemCandidates: []string{filepath.Join(dir, "missing.pem"), system},
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if want := filepath.Join(dir, "_ca", "agent-ca-bundle.pem"); out != want {
		t.Fatalf("output path = %q, want %q", out, want)
	}
	if n := certCount(t, out); n != 2 {
		t.Fatalf("bundle cert count = %d, want 2 (system + MITM)", n)
	}
}

func TestBuildFailsWithoutSystemBundle(t *testing.T) {
	dir := t.TempDir()
	mitm := writeTestCert(t, dir, "mitm.pem", "mitm-ca")

	_, err := Build(Options{
		MITMCAPath:       mitm,
		OutDir:           filepath.Join(dir, "_ca"),
		SystemCandidates: []string{filepath.Join(dir, "missing.pem")},
	})
	if err == nil {
		t.Fatal("Build succeeded without a system CA bundle, want error")
	}
	if !strings.Contains(err.Error(), "system CA bundle") {
		t.Fatalf("error = %v, want mention of system CA bundle", err)
	}
}

func TestBuildFailsWithoutMITMCA(t *testing.T) {
	dir := t.TempDir()
	system := writeTestCert(t, dir, "system.pem", "system-root")

	_, err := Build(Options{
		MITMCAPath:       filepath.Join(dir, "missing-mitm.pem"),
		OutDir:           filepath.Join(dir, "_ca"),
		SystemCandidates: []string{system},
	})
	if err == nil {
		t.Fatal("Build succeeded without the MITM CA, want error")
	}
}

func TestBuildReplacesStaleBundle(t *testing.T) {
	dir := t.TempDir()
	system := writeTestCert(t, dir, "system.pem", "system-root")
	first := writeTestCert(t, dir, "mitm1.pem", "mitm-one")
	second := writeTestCert(t, dir, "mitm2.pem", "mitm-two")
	outDir := filepath.Join(dir, "_ca")

	if _, err := Build(Options{MITMCAPath: first, OutDir: outDir, SystemCandidates: []string{system}}); err != nil {
		t.Fatalf("first Build: %v", err)
	}
	out, err := Build(Options{MITMCAPath: second, OutDir: outDir, SystemCandidates: []string{system}})
	if err != nil {
		t.Fatalf("second Build: %v", err)
	}
	if n := certCount(t, out); n != 2 {
		t.Fatalf("rebuilt bundle cert count = %d, want 2", n)
	}
	raw, err := os.ReadFile(out)
	if err != nil {
		t.Fatalf("read rebuilt bundle: %v", err)
	}
	secondPEM, _ := os.ReadFile(second)
	if !strings.Contains(string(raw), strings.TrimSpace(string(secondPEM))) {
		t.Fatal("rebuilt bundle does not contain the new MITM CA")
	}
}
