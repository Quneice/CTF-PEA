package desktop

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// 专用浏览器启动器：一键拉起默认走本工具 MITM 代理的 Chromium 内核窗口。
// 检测顺序照搬 CTF-NET：便携 Chromium（exe 同目录/cwd 的 thirdparty/chromium，
// 离线包用）→ Edge → Chrome → PATH。专用 profile 隔离日常浏览器；
// --ignore-certificate-errors 同时兜底 MITM 重签与 CTF 自签名靶机。

// BrowserCandidate 一个浏览器候选。Probe 返回该候选当前是否可用。
type BrowserCandidate struct {
	Name   string
	Path   string
	Source string // portable | edge | chrome | path
	Probe  func() bool
}

// BrowserInfo 检测到的浏览器。json tag 为小驼峰:Wails 绑定直接
// json.Marshal 返回值,字段名须与前端 vite-env.d.ts 的手写声明一致。
type BrowserInfo struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Source string `json:"source"`
}

// BrowserLaunchResult 一次专用浏览器启动的结果。
type BrowserLaunchResult struct {
	BrowserPath string `json:"browserPath"`
	ProfileDir  string `json:"profileDir"`
	ProxyAddr   string `json:"proxyAddr"`
	Pid         int    `json:"pid"`
}

// CaptureControl 抽象流量捕获开关（真实实现转接 server.Manager，测试注入 fake）。
type CaptureControl struct {
	Enabled   func() bool
	Enable    func() error
	ProxyAddr func() string
}

// procStarter 启动进程抽象，返回 PID（真实实现 exec.Command().Start()）。
type procStarter func(exe string, args []string) (int, error)

// buildBrowserArgs 构造 Chromium 启动参数；起始 URL 固定为最后一个元素。
func buildBrowserArgs(profileDir, proxyAddr, startURL string) []string {
	return []string{
		"--user-data-dir=" + profileDir,
		"--proxy-server=" + proxyAddr,
		"--ignore-certificate-errors",
		"--no-first-run",
		"--no-default-browser-check",
		startURL,
	}
}

// detectBrowser 依序探测候选，返回第一个命中项；全未命中报错。
func detectBrowser(candidates []BrowserCandidate) (BrowserInfo, error) {
	for _, c := range candidates {
		if c.Probe != nil && c.Probe() {
			return BrowserInfo{Path: c.Path, Name: c.Name, Source: c.Source}, nil
		}
	}
	return BrowserInfo{}, errors.New("未找到可用的 Chromium 内核浏览器（便携 Chromium/Edge/Chrome 均不可用）")
}

// launchBrowser 检测 → 确保捕获开启（已开则跳过，避免无谓的持久化与 MCP 重建）
// → 读代理地址 → 起进程（不 Wait，进程交给 OS）。
func launchBrowser(startURL string, candidates []BrowserCandidate, ctrl CaptureControl, profileDir string, start procStarter) (BrowserLaunchResult, error) {
	if strings.TrimSpace(startURL) == "" {
		return BrowserLaunchResult{}, errors.New("缺少起始 URL")
	}
	info, err := detectBrowser(candidates)
	if err != nil {
		return BrowserLaunchResult{}, err
	}
	if ctrl.Enabled != nil && !ctrl.Enabled() {
		if ctrl.Enable == nil {
			return BrowserLaunchResult{}, errors.New("捕获开关不可用")
		}
		if err := ctrl.Enable(); err != nil {
			return BrowserLaunchResult{}, fmt.Errorf("开启流量捕获失败: %w", err)
		}
	}
	proxyAddr := ctrl.ProxyAddr()
	if proxyAddr == "" {
		return BrowserLaunchResult{}, errors.New("代理地址不可用")
	}
	if err := os.MkdirAll(profileDir, 0o755); err != nil {
		return BrowserLaunchResult{}, fmt.Errorf("创建浏览器 profile 目录失败: %w", err)
	}
	args := buildBrowserArgs(profileDir, proxyAddr, startURL)
	pid, err := start(info.Path, args)
	if err != nil {
		return BrowserLaunchResult{}, fmt.Errorf("启动浏览器失败: %w", err)
	}
	return BrowserLaunchResult{
		BrowserPath: info.Path,
		ProfileDir:  profileDir,
		ProxyAddr:   proxyAddr,
		Pid:         pid,
	}, nil
}

// defaultBrowserCandidates CTF-NET 顺序的默认候选列表。
func defaultBrowserCandidates() []BrowserCandidate {
	cands := []BrowserCandidate{}
	add := func(name, source, path string) {
		if path == "" {
			return
		}
		cands = append(cands, BrowserCandidate{Name: name, Path: path, Source: source, Probe: func() bool {
			return fileExists(path)
		}})
	}
	// 便携 Chromium：离线包解在 exe 同目录或 cwd 的 thirdparty/chromium/。
	for _, base := range exeBases() {
		add("Chromium", "portable", filepath.Join(base, "thirdparty", "chromium", "chrome.exe"))
	}
	// Edge：Win11 必有。
	pf, pf86, local := programDirs()
	add("Edge", "edge", filepath.Join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
	add("Edge", "edge", filepath.Join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
	// Chrome：机器安装与用户级安装。
	add("Chrome", "chrome", filepath.Join(pf, "Google", "Chrome", "Application", "chrome.exe"))
	add("Chrome", "chrome", filepath.Join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
	add("Chrome", "chrome", filepath.Join(local, "Google", "Chrome", "Application", "chrome.exe"))
	// PATH 兜底。
	for _, name := range []string{"msedge", "chrome", "chromium"} {
		if p, err := exec.LookPath(name); err == nil {
			display := "Chrome"
			switch name {
			case "msedge":
				display = "Edge"
			case "chromium":
				display = "Chromium"
			}
			add(display, "path", p)
		}
	}
	return cands
}

func exeBases() []string {
	bases := []string{}
	if exe, err := os.Executable(); err == nil {
		bases = append(bases, filepath.Dir(exe))
	}
	if cwd, err := os.Getwd(); err == nil {
		bases = append(bases, cwd)
	}
	return bases
}

func programDirs() (programFiles, programFilesX86, localAppData string) {
	return os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("LOCALAPPDATA")
}

func fileExists(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

// defaultStarter 真实进程启动：Start 后不 Wait，进程交给 OS。
func defaultStarter(exe string, args []string) (int, error) {
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	return cmd.Process.Pid, nil
}

// DetectBrowser 用默认候选列表检测可用浏览器（App 绑定用）。
func DetectBrowser() (BrowserInfo, error) {
	return detectBrowser(defaultBrowserCandidates())
}

// LaunchBrowser 拉起专用浏览器（App 绑定用）。
func LaunchBrowser(startURL string, ctrl CaptureControl, profileDir string) (BrowserLaunchResult, error) {
	return launchBrowser(startURL, defaultBrowserCandidates(), ctrl, profileDir, defaultStarter)
}
