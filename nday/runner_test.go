package nday

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBuildPocArgs(t *testing.T) {
	got := BuildPocArgs("C:\\pocs\\a.py", "https://example.com/x", 30*time.Second, "http://127.0.0.1:18888")
	want := []string{"-I", "C:\\pocs\\a.py", "--target", "https://example.com/x", "--timeout", "30", "--json", "--proxy", "http://127.0.0.1:18888"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("args = %v, want %v", got, want)
	}
	got = BuildPocArgs("a.py", "http://x", time.Second, "")
	if strings.Contains(strings.Join(got, " "), "--proxy") {
		t.Fatalf("empty proxy should omit --proxy: %v", got)
	}
}

func TestParsePocStdout(t *testing.T) {
	cases := []struct {
		name, raw string
		want      bool
		evidence  string
	}{
		{"plain json", `{"vulnerable":true,"evidence":"ok"}`, true, "ok"},
		{"logs then json", "debug line\n{\"vulnerable\":false,\"evidence\":\"no\"}\n", false, "no"},
		{"pretty json", "log\n{\n  \"vulnerable\": true,\n  \"evidence\": \"pretty\"\n}\n", true, "pretty"},
	}
	for _, tc := range cases {
		got, err := ParsePocStdout(tc.raw)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if got.Vulnerable != tc.want || got.Evidence != tc.evidence {
			t.Fatalf("%s: %+v", tc.name, got)
		}
	}
	if _, err := ParsePocStdout("no json here"); err == nil {
		t.Fatal("non-JSON stdout accepted")
	}
}

func TestRunnerEnvFiltersSecrets(t *testing.T) {
	t.Setenv("CTF_PENTEST_SECRET_TOKEN", "top-secret")
	t.Setenv("MY_API_KEY", "api-secret")
	env := runnerEnv("http://127.0.0.1:18888", "C:\\ca.pem")
	joined := strings.Join(env, "\n")
	if strings.Contains(joined, "top-secret") || strings.Contains(joined, "api-secret") {
		t.Fatalf("secret leaked into runner env:\n%s", joined)
	}
	if !strings.Contains(joined, "HTTPS_PROXY=http://127.0.0.1:18888") {
		t.Fatalf("proxy missing: %s", joined)
	}
	if !strings.Contains(joined, "SSL_CERT_FILE=C:\\ca.pem") {
		t.Fatalf("CA missing: %s", joined)
	}
}

func pythonForTest(t *testing.T) string {
	t.Helper()
	// Prefer python.exe on Windows: python3.exe may be the Microsoft Store stub
	// that exits 9009 without running anything.
	for _, name := range []string{"python", "python3"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	t.Skip("python unavailable")
	return ""
}

func writeRunnerPoc(t *testing.T, code string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "poc.py")
	if err := os.WriteFile(p, []byte(code), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

const runnerPocTemplate = `import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--target")
p.add_argument("--proxy", default="")
p.add_argument("--timeout", type=int, default=10)
p.add_argument("--json", action="store_true")
a = p.parse_args()
%s
`

func TestRunPocFixture(t *testing.T) {
	py := pythonForTest(t)
	path := writeRunnerPoc(t, strings.ReplaceAll(runnerPocTemplate, "%s", `print(json.dumps({"vulnerable": True, "evidence": "fixture"}))`))
	res, err := RunPoc(context.Background(), RunRequest{
		PocPath: path, Target: "http://127.0.0.1:1", Timeout: 10 * time.Second, PythonPath: py,
		ProxyAddr: "http://127.0.0.1:18888", CACert: "C:\\ca.pem",
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != RunVulnerable || !res.Vulnerable || res.Evidence != "fixture" {
		t.Fatalf("result = %+v", res)
	}
}

func TestRunPocTimeout(t *testing.T) {
	py := pythonForTest(t)
	path := writeRunnerPoc(t, strings.ReplaceAll(runnerPocTemplate, "%s", "import time; time.sleep(5)"))
	start := time.Now()
	res, err := RunPoc(context.Background(), RunRequest{
		PocPath: path, Target: "http://127.0.0.1:1", Timeout: 100 * time.Millisecond, PythonPath: py,
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != RunTimeout {
		t.Fatalf("status = %q, want timeout", res.Status)
	}
	if time.Since(start) > 3*time.Second {
		t.Fatalf("timeout took too long: %v", time.Since(start))
	}
}

func TestRunnerOutputCap(t *testing.T) {
	py := pythonForTest(t)
	path := writeRunnerPoc(t, strings.ReplaceAll(runnerPocTemplate, "%s", "print('x' * 400000)"))
	res, err := RunPoc(context.Background(), RunRequest{
		PocPath: path, Target: "http://127.0.0.1:1", Timeout: 10 * time.Second, PythonPath: py,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Stdout) > maxRunOutput {
		t.Fatalf("stdout length = %d, want <= %d", len(res.Stdout), maxRunOutput)
	}
}
