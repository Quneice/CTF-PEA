// desktop_extras.go — 桌面版增量端点(见 docs/FORK.md:新文件,不动存量端点契约)。
// GET /api/desktop/env:探测运行环境依赖(node/npx/python/curl),
// 供设置页"运行环境"面板呈现安装状态与指引。探测思路与 customtool.go 的
// detectPython 一致:LookPath 找可执行文件,--version 取版本首行。
package server

import (
	"context"
	"net/http"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

// EnvTool 单项探测结果。
type EnvTool struct {
	Name    string `json:"name"`    // node | npx | python | curl
	Found   bool   `json:"found"`   // PATH 上是否可用
	Path    string `json:"path"`    // found=true 时为绝对路径
	Version string `json:"version"` // found=true 时为版本输出首行(单行,截断)
}

// probeEnv 探测四项依赖。Windows 下跳过 WindowsApps 占位 stub(同 detectPython)。
func probeEnv() []EnvTool {
	return []EnvTool{
		probeTool("node", "--version"),
		probeTool("npx", "--version"),
		probeTool("python", "--version"),
		probeTool("curl", "--version"),
	}
}

func probeTool(name, versionFlag string) EnvTool {
	p, err := exec.LookPath(name)
	if err != nil || p == "" {
		return EnvTool{Name: name, Found: false}
	}
	if runtime.GOOS == "windows" && strings.Contains(strings.ToLower(p), "windowsapps") {
		return EnvTool{Name: name, Found: false}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	probe := exec.CommandContext(ctx, p, versionFlag)
	hideCmdWindow(probe) // 启动探测 curl/git 不弹控制台
	out, err := probe.CombinedOutput()
	if err != nil && len(strings.TrimSpace(string(out))) == 0 {
		// 找到了但跑不动(损坏安装)→ 视为不可用
		return EnvTool{Name: name, Found: false}
	}
	line := versionLine(string(out))
	if len(line) > 120 {
		line = line[:120]
	}
	return EnvTool{Name: name, Found: true, Path: p, Version: line}
}

// versionLine 从 --version 输出中选版本首行:跳过 WARNING 前缀行,
// 取首个含数字的行(版本号必有数字);全被跳过时回退首行非空文本。
func versionLine(out string) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	fallback := ""
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if fallback == "" && !strings.HasPrefix(line, "WARNING") {
			fallback = line
		}
		if !strings.HasPrefix(line, "WARNING") && strings.ContainsAny(line, "0123456789") {
			return line
		}
	}
	return fallback
}

// desktopEnv 处理 GET /api/desktop/env。
func (s *Server) desktopEnv(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, map[string]any{"tools": probeEnv()})
}
