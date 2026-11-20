// Package desktop 是 ARTEX 桌面版(Wails 壳)的适配层:数据目录、端口、
// 进程内启动/停止、skills 解压。它是除 db/ 外唯一允许改变上游行为的代码区
// (见 docs/FORK.md)。
package desktop

import (
	"os"
	"path/filepath"
)

// appDirName 数据目录名;所有桌面版运行时产物(SQLite、skills、jwt.key、
// 流量记录)都收敛在这个目录下,卸载/重置只需删它。
const appDirName = "artex-desktop"

// 默认监听地址。避开用户机器上可能并存的服务:
//   - 8787/8788:Docker 版 ARTEX(用户当前部署)占用
//   - 18787/18788:桌面版 API 与流量代理
const (
	defaultAddr      = "127.0.0.1:18787"
	defaultProxyAddr = "127.0.0.1:18788"
)

// DataDir 返回桌面版数据目录(%APPDATA%/artex-desktop),不存在则创建。
// 上游以 exe 所在目录为 BaseDir,桌面版改用用户配置目录:Program Files
// 等安装位置通常不可写,且多用户互不干扰。
func DataDir() string {
	base, err := os.UserConfigDir() // Windows: %APPDATA%(Roaming)
	if err != nil || base == "" {
		// 无用户配置目录的极端环境:退回 exe 目录(上游语义)。
		if exe, e := os.Executable(); e == nil {
			base = filepath.Dir(exe)
		} else {
			base = "."
		}
	}
	dir := filepath.Join(base, appDirName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		// 创建失败时返回路径,让调用方在真正打开资源时拿到明确错误,
		// 这里不吞也不 panic。
		return dir
	}
	return dir
}

// Addr 返回后端 API 默认监听地址。
func Addr() string { return defaultAddr }

// ProxyAddr 返回流量记录代理默认监听地址。
func ProxyAddr() string { return defaultProxyAddr }

// KeyDir 返回 JWT 签名密钥目录(%APPDATA%/artex-desktop-keys)。
// 必须在工作区根(DataDir,可被 /api/workspace/* 浏览/下载)之外——
// 密钥放里面等于任何已登录会话(含读了恶意目标内容的 agent)可拉走
// 铸造永久 token。与 DataDir 平级,卸载/重置时一并删除。
func KeyDir() string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		if exe, e := os.Executable(); e == nil {
			base = filepath.Dir(exe)
		} else {
			base = "."
		}
	}
	dir := filepath.Join(base, appDirName+"-keys")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return dir
	}
	return dir
}

// SQLitePath 返回主数据库文件路径。
func SQLitePath() string { return filepath.Join(DataDir(), "artex.db") }
