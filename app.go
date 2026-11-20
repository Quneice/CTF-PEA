// Wails App 结构体:桌面壳的后端生命周期管理。
// Startup 里按 desktop.Boot 组装 ARTEX server(进程内),Shutdown 优雅停止。
package main

import (
	"context"
	"time"
	"fmt"
	"path/filepath"

	"github.com/Autumn-27/artex/desktop"
	"github.com/Autumn-27/artex/server"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App 暴露给前端的最小绑定面:后端地址与启动状态。
// 前端随后全部走 HTTP/SSE 与后端通信(见 docs/FORK.md)。
type App struct {
	ctx    context.Context
	handle *desktop.BootHandle
	addr   string
	state  string // starting | ready | failed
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

	// 2) 进程内启动 ARTEX server(SQLite + 禁自更新)。
	// KeyDir 独立于工作区根:工作区可被 /api/workspace/* 浏览/下载,
	// JWT 签名密钥放里面等于可被拉走铸造永久 token(上游同款约束)。
	handle, err := desktop.Boot(ctx, desktop.BootOptions{
		Addr:      desktop.Addr(),
		DataDir:   desktop.DataDir(),
		KeyDir:    desktop.KeyDir(),
		ProxyAddr: desktop.ProxyAddr(),
		SkillDir:  skillsDir,
	})
	if err != nil {
		a.state = "failed"
		runtime.LogErrorf(ctx, "server 启动失败: %v", err)
		return
	}
	a.handle = handle
	a.addr = "http://" + handle.Addr()
	a.state = "ready"
	runtime.LogInfof(ctx, "ARTEX server 就绪:%s", a.addr)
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

// BootState 返回 "starting"|"ready"|"failed",供前端区分连接态。
func (a *App) BootState() string {
	return a.state
}

// 供 desktop.Boot 返回类型引用(server.New/server.Handler 装配在 boot.go)。
var _ = server.New
var _ = fmt.Sprintf
