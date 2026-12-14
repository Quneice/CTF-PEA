// Wails App 结构体:桌面壳的后端生命周期管理。
// Startup 里按 desktop.Boot 组装 CTF-PENTEST server(进程内),Shutdown 优雅停止。
package main

import (
	"context"
	"fmt"
	"path/filepath"
	"time"

	"github.com/Quneice/CTF-PEA/desktop"
	"github.com/Quneice/CTF-PEA/server"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App 暴露给前端的最小绑定面:后端地址与启动状态。
// 前端随后全部走 HTTP/SSE 与后端通信(见 docs/FORK.md)。
type App struct {
	ctx     context.Context
	handle  *desktop.BootHandle
	addr    string
	state   string // starting | ready | failed
	bootErr string // Boot 失败原因(含端口占用者),前端失败页展示
}

func NewApp() *App {
	return &App{state: "starting"}
}

// startup 在 wails Startup 阶段由 runtime 调用。
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx

	// 1) skills 内嵌解压(幂等)。
	skillsDir, err := desktop.EnsureSkills(filepath.Join(desktop.DataDir(), "skills"))
	if err != nil {
		a.state = "failed"
		runtime.LogErrorf(ctx, "skills 解压失败: %v", err)
		return
	}

	// 2) 进程内启动 CTF-PENTEST server(SQLite + 禁自更新)。
	// KeyDir 独立于工作区根:工作区可被 /api/workspace/* 浏览/下载,
	// JWT 签名密钥放里面等于可被拉走铸造永久 token(上游同款约束)。
	handle, err := desktop.Boot(ctx, desktop.BootOptions{
		Addr:      desktop.Addr(),
		DataDir:   desktop.DataDir(),
		DBPath:    desktop.SQLitePath(),
		KeyDir:    desktop.KeyDir(),
		ProxyAddr: desktop.ProxyAddr(),
		SkillDir:  skillsDir,
	})
	if err != nil {
		a.state = "failed"
		a.bootErr = err.Error()
		runtime.LogErrorf(ctx, "server 启动失败: %v", err)
		return
	}
	a.handle = handle
	a.addr = "http://" + handle.Addr()
	a.state = "ready"
	runtime.LogInfof(ctx, "CTF-PENTEST server 就绪:%s", a.addr)
}

// shutdown 在 wails Shutdown 阶段由 runtime 调用;优雅停止 server。
func (a *App) shutdown(ctx context.Context) {
	if a.handle != nil {
		if err := a.handle.Stop(5 * time.Second); err != nil {
			runtime.LogErrorf(ctx, "server 停止异常: %v", err)
		}
	}
}

// BackendAddr 返回后端 API 基地址(前端 HTTP/SSE 使用,不硬编码端口)。
func (a *App) BackendAddr() string {
	return a.addr
}

// BrowserDetect 检测可用专用浏览器(便携 Chromium → Edge → Chrome → PATH)。
// 前端据此展示「一键拉起」按钮或降级提示。
func (a *App) BrowserDetect() (desktop.BrowserInfo, error) {
	return desktop.DetectBrowser()
}

// BrowserLaunch 拉起专用浏览器:流量捕获未开启时自动开启,代理指向本工具
// MITM,专用 profile 隔离日常浏览器。进程交给 OS,不随应用退出而结束。
func (a *App) BrowserLaunch(url string) (desktop.BrowserLaunchResult, error) {
	if a.handle == nil || a.handle.Manager() == nil {
		return desktop.BrowserLaunchResult{}, fmt.Errorf("服务尚未就绪,无法启动浏览器")
	}
	mgr := a.handle.Manager()
	ctrl := desktop.CaptureControl{
		Enabled:   mgr.TrafficEnabled,
		Enable:    func() error { return mgr.SetTrafficEnabled(true) },
		ProxyAddr: mgr.ProxyAddr,
	}
	return desktop.LaunchBrowser(url, ctrl, filepath.Join(desktop.DataDir(), "browser-profile"))
}

// SelectDirectory 打开系统目录选择器,返回用户选中的目录;取消时返回空串。
// 前端用它代替手填 Nday 库根目录,避免路径拼写错误。
func (a *App) SelectDirectory(title, defaultDir string) (string, error) {
	if a.ctx == nil {
		return "", fmt.Errorf("应用尚未启动")
	}
	return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{
		Title:            title,
		DefaultDirectory: defaultDir,
	})
}

// SelectFile 打开系统文件选择器,返回用户选中的文件;取消时返回空串。
// 前端用它指定 nuclei 可执行文件,避免手填路径拼写错误。
func (a *App) SelectFile(title, defaultDir string) (string, error) {
	if a.ctx == nil {
		return "", fmt.Errorf("应用尚未启动")
	}
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:            title,
		DefaultDirectory: defaultDir,
		Filters: []runtime.FileFilter{
			{DisplayName: "可执行文件 (*.exe)", Pattern: "*.exe"},
			{DisplayName: "所有文件 (*.*)", Pattern: "*"},
		},
	})
}

// BootState 返回 "starting"|"ready"|"failed",供前端区分连接态。
func (a *App) BootState() string {
	return a.state
}

// BootError 返回 Boot 失败原因(含端口占用者);成功时为空。
func (a *App) BootError() string {
	return a.bootErr
}

// secondInstanceLaunch 在已有实例里收到第二次启动通知:唤起窗口聚焦,
// 第二个进程由 wails 自行退出——双开从此不再走到「端口被占」失败页。
func (a *App) secondInstanceLaunch(data options.SecondInstanceData) {
	if a.ctx == nil {
		return
	}
	runtime.WindowUnminimise(a.ctx)
	runtime.WindowShow(a.ctx)
}

// 供 desktop.Boot 返回类型引用(server.New/server.Handler 装配在 boot.go)。
var _ = server.New
var _ = fmt.Sprintf
