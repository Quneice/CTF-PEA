// CTF-PENTEST 入口:Wails v2 壳。
package main

import (
	"embed"
	"os"

	"github.com/Quneice/CTF-PEA/desktop"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	if desktop.IsTunHelperCommand(os.Args[1:]) {
		os.Exit(desktop.RunTunHelper(os.Args[1:]))
	}
	app := NewApp()

	err := wails.Run(&options.App{
		Title:            "CTF-PENTEST",
		Width:            1440,
		Height:           900,
		MinWidth:         1024,
		MinHeight:        700,
		AssetServer:      &assetserver.Options{Assets: assets},
		OnStartup:        app.startup,
		OnShutdown:       app.shutdown,
		// 单实例锁:第二次启动不再因端口被旧实例占用而 Boot 失败 → 前端 404「Not Found」
		// (Phase2.1 backlog #18 根治半边),而是唤起已有实例的窗口后自行退出。
		// UniqueId 跟随实际监听地址,CTF_PENTEST_ADDR 改端口时不会和另一端口的实例互锁。
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId:               "ctf-pentest-" + desktop.Addr() + "-singleton",
			OnSecondInstanceLaunch: app.secondInstanceLaunch,
		},
		Windows: &windows.Options{
			WebviewIsTransparent: false,
		},
		Bind: []interface{}{app},
	})
	if err != nil {
		println("启动失败:", err.Error())
	}
}
