package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	actool "github.com/Autumn-27/norma/tool"
	"golang.org/x/text/encoding/simplifiedchinese"
)

// projectBashTool keeps the SDK's Bash schema/permissions but chooses a real
// POSIX shell on Windows. The SDK hardcodes PowerShell, while its prompt tells
// the model to chain commands with && and use pipes/heredocs — a mismatch that
// makes ordinary investigative commands fail before the model can reason.
type projectBashTool struct{ actool.CoreTool }

// globalEgressEnabled 由 Server 在启动时注入（agent 不能反向 import server）。
// 只在配置了全局代理时启用原始 TCP 告警与提示词约束。
var globalEgressEnabled atomic.Pointer[func() bool]

// SetGlobalEgressProvider wires a predicate that reports whether a global egress
// proxy is configured. Must be called once at boot, before agents run.
func SetGlobalEgressProvider(fn func() bool) {
	if fn == nil {
		globalEgressEnabled.Store(nil)
		return
	}
	globalEgressEnabled.Store(&fn)
}

func globalEgressOn() bool {
	p := globalEgressEnabled.Load()
	return p != nil && (*p)()
}

// NewProjectBash wraps the SDK Bash tool: on Windows it chooses a real POSIX
// shell; on every platform it appends a raw-TCP egress warning when a global
// proxy is configured.
func NewProjectBash(base actool.CoreTool) actool.CoreTool {
	if base == nil {
		return base
	}
	return &projectBashTool{CoreTool: base}
}

func (b *projectBashTool) Call(ctx context.Context, input json.RawMessage, tc *actool.ToolContext) (actool.Result, error) {
	var in struct {
		Command         string `json:"command"`
		TimeoutMS       int    `json:"timeout_ms"`
		RunInBackground bool   `json:"run_in_background"`
	}
	if err := json.Unmarshal(input, &in); err != nil {
		return actool.Result{}, err
	}
	if strings.TrimSpace(in.Command) == "" {
		return actool.Errorf("Error: command is required"), nil
	}
	warning := egressWarningForCommand(in.Command)
	if runtime.GOOS != "windows" {
		res, err := b.CoreTool.Call(ctx, input, tc)
		return withEgressWarning(res, warning), err
	}
	// Background tasks are owned by the SDK's task manager, whose shell is fixed
	// to PowerShell. Keep that path rather than duplicating process supervision;
	// foreground calls (the common investigative path) use the POSIX shell.
	if in.RunInBackground {
		res, err := b.CoreTool.Call(ctx, input, tc)
		return withEgressWarning(res, warning), err
	}
	timeout := 120 * time.Second
	if in.TimeoutMS > 0 {
		timeout = time.Duration(in.TimeoutMS) * time.Millisecond
		if timeout > 600*time.Second {
			timeout = 600 * time.Second
		}
	}
	res, err := runProjectBash(ctx, in.Command, timeout, tc)
	return withEgressWarning(res, warning), err
}

func runProjectBash(ctx context.Context, command string, timeout time.Duration, tc *actool.ToolContext) (actool.Result, error) {
	bash := findWindowsBash()
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var cmd *exec.Cmd
	if bash != "" {
		cmd = exec.CommandContext(cctx, bash, "-c", command)
	} else {
		// No Git Bash: keep PowerShell usable with UTF-8 output and command
		// chaining via ';' (the model still sees the Bash tool description).
		cmd = exec.CommandContext(cctx, "powershell", "-NoProfile", "-NonInteractive", "-Command",
			"[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[Console]::OutputEncoding;"+command)
	}
	if tc != nil {
		cmd.Dir = tc.WorkingDir
	}
	cmd.Env = projectBashEnv(tc, bash)

	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()

	out := decodeConsoleOutput(buf.Bytes())
	if cctx.Err() == context.DeadlineExceeded {
		return actool.Errorf(out + fmt.Sprintf("\n\n[command timed out after %s]", timeout)), nil
	}
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			if strings.TrimSpace(out) == "" {
				out = "(no output)"
			}
			return actool.Errorf(fmt.Sprintf("%s\n\n[exit code %d]", out, ee.ExitCode())), nil
		}
		return actool.Errorf(fmt.Sprintf("%s\n\n[failed to run: %v]", out, err)), nil
	}
	if strings.TrimSpace(out) == "" {
		out = "(command produced no output)"
	}
	return actool.Text(out), nil
}

// projectBashEnv layers UTF-8 settings (and Git's coreutils path) on top of the
// caller's env. os/exec dedups case-insensitively on Windows, keeping the last
// occurrence, so these override inherited values.
func projectBashEnv(tc *actool.ToolContext, bash string) []string {
	env := os.Environ()
	if tc != nil && len(tc.Env) > 0 {
		env = append(env, tc.Env...)
	}
	env = append(env,
		"PYTHONIOENCODING=utf-8",
		"PYTHONUTF8=1",
		"LANG=C.UTF-8",
		"LC_ALL=C.UTF-8",
	)
	if bash != "" {
		dirs := []string{filepath.Dir(bash)}
		root := filepath.Dir(filepath.Dir(bash))
		dirs = append(dirs, filepath.Join(root, "usr", "bin"), filepath.Join(root, "mingw64", "bin"))
		env = append(env, "PATH="+strings.Join(dirs, ";")+";"+os.Getenv("PATH"))
	}
	return env
}

// decodeConsoleOutput prefers UTF-8 and falls back to GB18030, which covers the
// GBK output Windows Python/PowerShell produce when PYTHONIOENCODING is absent.
func decodeConsoleOutput(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	if decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(b); err == nil {
		return string(decoded)
	}
	return string(b)
}

var winBash = struct {
	once sync.Once
	path string
}{}

// findWindowsBash returns Git Bash (not WSL's System32 bash.exe). It prefers an
// explicit override so installations outside Program Files still work.
func findWindowsBash() string {
	winBash.once.Do(func() {
		if p := strings.TrimSpace(os.Getenv("CTF_PENTEST_BASH")); p != "" {
			if isExecutableFile(p) {
				winBash.path = p
				return
			}
		}
		candidates := []string{
			`C:\Program Files\Git\bin\bash.exe`,
			`C:\Program Files\Git\usr\bin\bash.exe`,
			`C:\Program Files (x86)\Git\bin\bash.exe`,
		}
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			candidates = append(candidates, filepath.Join(local, "Programs", "Git", "bin", "bash.exe"))
		}
		for _, p := range candidates {
			if isExecutableFile(p) {
				winBash.path = p
				return
			}
		}
		if p, err := exec.LookPath("bash.exe"); err == nil &&
			!strings.Contains(strings.ToLower(p), `\system32\`) {
			winBash.path = p
		}
	})
	return winBash.path
}

func isExecutableFile(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && !fi.IsDir()
}
