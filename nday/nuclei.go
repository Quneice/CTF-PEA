package nday

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var nucleiVersionRe = regexp.MustCompile(`(?i)Nuclei Engine Version:\s*(v[0-9][0-9A-Za-z.-]*)`)

// ResolveNucleiPath finds the nuclei binary: explicit setting, env override,
// PATH, the known workbench location, then next to the app executable.
func ResolveNucleiPath(saved string) string {
	if path := strings.TrimSpace(saved); path != "" && isRegularFile(path) {
		return path
	}
	if path := strings.TrimSpace(os.Getenv("CTF_PENTEST_NUCLEI")); path != "" && isRegularFile(path) {
		return path
	}
	if path, err := exec.LookPath("nuclei"); err == nil {
		return path
	}
	for _, path := range defaultNucleiCandidates() {
		if isRegularFile(path) {
			return path
		}
	}
	return ""
}

// NucleiVersion returns "vX.Y.Z" parsed from nuclei -version, or "".
func NucleiVersion(path string) string {
	if !isRegularFile(path) {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "-version").CombinedOutput()
	if err != nil {
		return ""
	}
	if m := nucleiVersionRe.FindSubmatch(out); m != nil {
		return string(m[1])
	}
	return ""
}

func defaultNucleiCandidates() []string {
	var out []string
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		out = append(out,
			filepath.Join(home, "Desktop", "安全方向", "渗透测试工作台-3", "POC", "nuclei", "nuclei.exe"),
			filepath.Join(home, "Desktop", "安全方向", "渗透测试工作台-3", "POC", "nuclei", "nuclei"),
		)
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		out = append(out, filepath.Join(dir, "nuclei.exe"), filepath.Join(dir, "nuclei"))
	}
	return out
}

func isRegularFile(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && !fi.IsDir()
}

// NucleiRunRequest is one controlled Nuclei template execution.
type NucleiRunRequest struct {
	PocPath    string
	Target     string
	NucleiPath string
	ProxyAddr  string
	CACert     string
	Timeout    time.Duration
}

// NucleiMatch is one parsed JSONL finding line.
type NucleiMatch struct {
	TemplateID  string
	Name        string
	Severity    string
	MatchedAt   string
	MatcherName string
}

// BuildNucleiArgs renders the controlled nuclei invocation.
func BuildNucleiArgs(templatePath, target string, timeout time.Duration, proxy string) []string {
	secs := int(timeout.Seconds())
	if secs <= 0 {
		secs = 30
	}
	if secs > 120 {
		secs = 120
	}
	args := []string{
		"-u", target, "-t", templatePath,
		"-j", "-silent", "-nc",
		"-timeout", strconv.Itoa(secs),
		"-retries", "1", "-duc",
	}
	if strings.TrimSpace(proxy) != "" {
		args = append(args, "-proxy", proxy)
	}
	return args
}

type nucleiResultLine struct {
	TemplateID  string `json:"template-id"`
	MatcherName string `json:"matcher-name"`
	MatchedAt   string `json:"matched-at"`
	Host        string `json:"host"`
	Info        struct {
		Name     string `json:"name"`
		Severity string `json:"severity"`
	} `json:"info"`
}

// ParseNucleiJSONL extracts finding lines, ignoring logs and malformed rows.
func ParseNucleiJSONL(stdout string) []NucleiMatch {
	out := []NucleiMatch{}
	for _, line := range strings.Split(stdout, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || !strings.HasPrefix(line, "{") {
			continue
		}
		var row nucleiResultLine
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			continue
		}
		if strings.TrimSpace(row.TemplateID) == "" {
			continue
		}
		out = append(out, NucleiMatch{
			TemplateID: row.TemplateID, Name: row.Info.Name, Severity: row.Info.Severity,
			MatchedAt: row.MatchedAt, MatcherName: row.MatcherName,
		})
	}
	return out
}

// RunNuclei executes one template in a bounded child process. It is not a
// sandbox; the caller enforces scope and approval.
func RunNuclei(ctx context.Context, req NucleiRunRequest) (RunResult, error) {
	if strings.TrimSpace(req.NucleiPath) == "" {
		return RunResult{}, errors.New("nuclei binary unavailable")
	}
	if strings.TrimSpace(req.PocPath) == "" {
		return RunResult{}, errors.New("nuclei template path is empty")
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
	workDir, err := os.MkdirTemp("", "ctf-pentest-nuclei-")
	if err != nil {
		return RunResult{}, fmt.Errorf("nuclei workdir: %w", err)
	}
	defer os.RemoveAll(workDir)

	args := BuildNucleiArgs(req.PocPath, req.Target, timeout, req.ProxyAddr)
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, req.NucleiPath, args...)
	cmd.Dir = workDir
	cmd.Env = runnerEnv(req.ProxyAddr, req.CACert)
	stdout := &cappedBuffer{max: maxRunOutput}
	stderr := &cappedBuffer{max: maxRunOutput}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	res := RunResult{TrafficHint: fmt.Sprintf("target=%s proxy=%s", req.Target, req.ProxyAddr)}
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

	matches := ParseNucleiJSONL(res.Stdout)
	if len(matches) == 0 {
		res.Status = RunNotVulnerable
		return res, nil
	}
	first := matches[0]
	parts := []string{first.TemplateID, first.MatchedAt}
	if first.Name != "" {
		parts = append(parts, first.Name)
	}
	res.Vulnerable = true
	res.Status = RunVulnerable
	res.Evidence = strings.TrimSpace(strings.Join(parts, " "))
	return res, nil
}
