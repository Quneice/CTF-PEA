package nday

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maxRunOutput = 256 << 10 // 256 KiB per stream

// POC run statuses (mirror poc_runs.status).
const (
	RunRunning       = "running"
	RunOK            = "ok"
	RunVulnerable    = "vulnerable"
	RunNotVulnerable = "not_vulnerable"
	RunError         = "error"
	RunTimeout       = "timeout"
	RunDenied        = "denied"
)

// RunRequest is one controlled POC execution. The caller must have already
// checked POC status, task scope and approval.
type RunRequest struct {
	PocID      int64
	PocPath    string
	TaskID     int64
	Target     string
	Timeout    time.Duration
	PythonPath string
	ProxyAddr  string
	CACert     string
}

// RunResult is the bounded execution result.
type RunResult struct {
	RunID       int64  `json:"run_id,omitempty"`
	Status      string `json:"status"`
	ExitCode    int    `json:"exit_code"`
	Stdout      string `json:"stdout,omitempty"`
	Stderr      string `json:"stderr,omitempty"`
	Evidence    string `json:"evidence,omitempty"`
	Vulnerable  bool   `json:"vulnerable"`
	TrafficHint string `json:"traffic_hint,omitempty"`
}

// PocOutput is the JSON contract printed by generated POCs.
type PocOutput struct {
	Vulnerable      bool   `json:"vulnerable"`
	Evidence        string `json:"evidence"`
	Request         string `json:"request,omitempty"`
	ResponseExcerpt string `json:"response_excerpt,omitempty"`
}

// BuildPocArgs renders the controlled Python invocation.
func BuildPocArgs(pocPath, target string, timeout time.Duration, proxy string) []string {
	secs := int(timeout.Seconds())
	if secs <= 0 {
		secs = 30
	}
	args := []string{"-I", pocPath, "--target", target, "--timeout", strconv.Itoa(secs), "--json"}
	if strings.TrimSpace(proxy) != "" {
		args = append(args, "--proxy", proxy)
	}
	return args
}

// ParsePocStdout finds the final JSON result, tolerating log lines and pretty JSON.
func ParsePocStdout(stdout string) (PocOutput, error) {
	var out PocOutput
	trimmed := strings.TrimSpace(stdout)
	if trimmed == "" {
		return out, errors.New("empty POC stdout")
	}
	if json.Unmarshal([]byte(trimmed), &out) == nil {
		return out, nil
	}
	lines := strings.Split(trimmed, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		candidate := strings.TrimSpace(strings.Join(lines[i:], "\n"))
		if candidate == "" || !strings.HasPrefix(candidate, "{") {
			continue
		}
		if json.Unmarshal([]byte(candidate), &out) == nil {
			return out, nil
		}
	}
	return out, errors.New("no JSON result in POC stdout")
}

// RunPoc executes one POC in an isolated child process with a deadline, a clean
// environment and bounded output. It is not an OS sandbox.
func RunPoc(ctx context.Context, req RunRequest) (RunResult, error) {
	if strings.TrimSpace(req.PythonPath) == "" {
		return RunResult{}, errors.New("python interpreter unavailable")
	}
	if strings.TrimSpace(req.PocPath) == "" {
		return RunResult{}, errors.New("poc path is empty")
	}
	if strings.TrimSpace(req.Target) == "" {
		return RunResult{}, errors.New("target is empty")
	}
	timeout := req.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	if timeout > 120*time.Second {
		timeout = 120 * time.Second
	}
	workDir, err := os.MkdirTemp("", "ctf-pentest-poc-")
	if err != nil {
		return RunResult{}, fmt.Errorf("poc workdir: %w", err)
	}
	defer os.RemoveAll(workDir)

	args := BuildPocArgs(req.PocPath, req.Target, timeout, req.ProxyAddr)
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, req.PythonPath, args...)
	cmd.Dir = workDir
	cmd.Env = runnerEnv(req.ProxyAddr, req.CACert)
	stdout := &cappedBuffer{max: maxRunOutput}
	stderr := &cappedBuffer{max: maxRunOutput}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	res := RunResult{
		TrafficHint: fmt.Sprintf("target=%s proxy=%s", req.Target, req.ProxyAddr),
	}
	runErr := cmd.Run()
	res.Stdout = stdout.String()
	res.Stderr = stderr.String()
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			res.ExitCode = exitErr.ExitCode()
		}
		if runCtx.Err() == context.DeadlineExceeded {
			res.Status = RunTimeout
			return res, nil
		}
		res.Status = RunError
		if res.Stderr == "" {
			res.Stderr = runErr.Error()
		}
		return res, nil
	}
	out, err := ParsePocStdout(res.Stdout)
	if err != nil {
		res.Status = RunError
		if res.Stderr == "" {
			res.Stderr = err.Error()
		}
		return res, nil
	}
	res.Vulnerable = out.Vulnerable
	res.Evidence = out.Evidence
	if out.Vulnerable {
		res.Status = RunVulnerable
	} else {
		res.Status = RunNotVulnerable
	}
	return res, nil
}

type cappedBuffer struct {
	buf bytes.Buffer
	max int
}

func (w *cappedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if w.buf.Len() < w.max {
		remaining := w.max - w.buf.Len()
		if remaining > len(p) {
			remaining = len(p)
		}
		_, _ = w.buf.Write(p[:remaining])
	}
	return n, nil
}

func (w *cappedBuffer) String() string { return w.buf.String() }

func runnerEnv(proxy, ca string) []string {
	env := map[string]string{}
	for _, kv := range os.Environ() {
		i := strings.IndexByte(kv, '=')
		if i <= 0 {
			continue
		}
		key := kv[:i]
		if isSecretEnvKey(key) {
			continue
		}
		env[key] = kv[i+1:]
	}
	env["PYTHONIOENCODING"] = "utf-8"
	env["PYTHONDONTWRITEBYTECODE"] = "1"
	if strings.TrimSpace(proxy) != "" {
		for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
			env[key] = proxy
		}
		delete(env, "NO_PROXY")
		delete(env, "no_proxy")
	}
	if strings.TrimSpace(ca) != "" {
		env["SSL_CERT_FILE"] = ca
		env["REQUESTS_CA_BUNDLE"] = ca
	}
	keys := make([]string, 0, len(env))
	for key := range env {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		out = append(out, key+"="+env[key])
	}
	return out
}

func isSecretEnvKey(key string) bool {
	upper := strings.ToUpper(key)
	if strings.HasPrefix(upper, "CTF_PENTEST_") {
		return true
	}
	for _, needle := range []string{"KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL"} {
		if strings.Contains(upper, needle) {
			return true
		}
	}
	return false
}
