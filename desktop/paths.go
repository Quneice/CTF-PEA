// Package desktop 是 CTF-PENTEST 桌面版(Wails 壳)的适配层:数据目录、端口、
// 进程内启动/停止、skills 解压。它是除 db/ 外唯一允许改变上游行为的代码区
// (见 docs/FORK.md)。
package desktop

import (
	"log"
	"os"
	"path/filepath"
)

const (
	appDirName = "CTF-PENTEST"
	keyDirName = "CTF-PENTEST-keys"
	dbFileName = "ctf-pentest.db"

	// 旧版本目录/文件名只在迁移路径中使用,不参与新安装的命名。
	legacyAppDirName = "artex-desktop"
	legacyKeyDirName = "artex-desktop-keys"
	legacyDBFileName = "artex.db"
)

// renamePath 是 os.Rename 的测试注入点:迁移失败必须能回退,且回退路径可测。
var renamePath = os.Rename

// 默认监听地址。避开用户机器上可能并存的服务:
//   - 8787/8788:Docker 版占用
//   - 18787/18788:另一项目 artex-desktop 占用,不能动
//   - 18887/18888:桌面版 API 与流量代理
const (
	defaultAddr      = "127.0.0.1:18887"
	defaultProxyAddr = "127.0.0.1:18888"
)

// configBase 返回用户配置根目录;无用户配置目录的极端环境退回 exe 目录。
func configBase() string {
	base, err := os.UserConfigDir() // Windows: %APPDATA%(Roaming)
	if err == nil && base != "" {
		return base
	}
	if exe, e := os.Executable(); e == nil {
		return filepath.Dir(exe)
	}
	return "."
}

// migrateDir 返回应使用的目录。新目录已存在则优先;否则把旧目录整体改名过来。
// 改名失败时回退旧目录,保证数据仍可打开,绝不返回一个空的新目录。
func migrateDir(currentName, legacyName string) string {
	current := filepath.Join(configBase(), currentName)
	legacy := filepath.Join(configBase(), legacyName)
	if _, err := os.Stat(current); err == nil {
		if _, lerr := os.Stat(legacy); lerr == nil {
			log.Printf("[desktop] 新旧目录并存,使用新目录 %s,旧目录 %s 保持不变", current, legacy)
		}
		return current
	}
	if _, err := os.Stat(legacy); err != nil {
		return current
	}
	if err := renamePath(legacy, current); err != nil {
		log.Printf("[desktop] 迁移旧数据目录失败,继续使用 %s: %v", legacy, err)
		return legacy
	}
	log.Printf("[desktop] 已迁移数据目录 %s -> %s", legacy, current)
	return current
}

// DataDir 返回桌面版数据目录(%APPDATA%/CTF-PENTEST),不存在则创建。
// 首次启动会把旧目录整体迁移过来;迁移失败时继续使用旧目录。
func DataDir() string {
	dir := migrateDir(appDirName, legacyAppDirName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		// 创建失败时返回路径,让调用方在真正打开资源时拿到明确错误,
		// 这里不吞也不 panic。
		return dir
	}
	return dir
}

// Addr 返回后端 API 监听地址。CTF_PENTEST_ADDR 可覆盖默认值,便于在端口冲突时
// 不重新编译直接换端口。
func Addr() string {
	if v := os.Getenv("CTF_PENTEST_ADDR"); v != "" {
		return v
	}
	return defaultAddr
}

// ProxyAddr 返回流量记录代理监听地址。CTF_PENTEST_PROXY_ADDR 可覆盖默认值。
func ProxyAddr() string {
	if v := os.Getenv("CTF_PENTEST_PROXY_ADDR"); v != "" {
		return v
	}
	return defaultProxyAddr
}

// ToolsDataDir returns the pentest-tools sidecar data directory. It is a sibling
// of DataDir, not a child: DataDir is browsable through /api/workspace/*, and
// tool artifacts/logs may contain credentials or captured traffic.
func ToolsDataDir() string {
	dir := os.Getenv("CTF_PENTEST_TOOLS_DIR")
	if dir == "" {
		dir = filepath.Join(configBase(), "CTF-PENTEST-tools")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return dir
	}
	return dir
}

// KeyDir 返回 JWT 签名密钥目录(%APPDATA%/CTF-PENTEST-keys)。
// 必须在工作区根(DataDir,可被 /api/workspace/* 浏览/下载)之外——
// 密钥放里面等于任何已登录会话(含读了恶意目标内容的 agent)可拉走
// 铸造永久 token。与 DataDir 平级,卸载/重置时一并删除。
func KeyDir() string {
	dir := migrateDir(keyDirName, legacyKeyDirName)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return dir
	}
	return dir
}

// SQLitePath 返回主数据库文件路径。首次启动会把旧数据库文件及其 -wal/-shm
// 一并改名;任一改名失败则回退旧路径,避免打开一个空库。
func SQLitePath() string {
	dir := DataDir()
	target := filepath.Join(dir, dbFileName)
	legacy := filepath.Join(dir, legacyDBFileName)
	if _, err := os.Stat(target); err == nil {
		if _, lerr := os.Stat(legacy); lerr == nil {
			log.Printf("[desktop] 新旧数据库并存,使用 %s,旧文件 %s 保持不变", target, legacy)
		}
		return target
	}
	if _, err := os.Stat(legacy); err != nil {
		return target
	}
	type moved struct{ from, to string }
	var done []moved
	// 先移 WAL/SHM,最后移主库:主库移成功之前任何失败都能完整回滚。
	for _, suffix := range []string{"-wal", "-shm", ""} {
		from := legacy + suffix
		to := target + suffix
		if _, err := os.Stat(from); err != nil {
			continue
		}
		if err := renamePath(from, to); err != nil {
			log.Printf("[desktop] 迁移数据库文件失败,继续使用 %s: %v", legacy, err)
			for i := len(done) - 1; i >= 0; i-- {
				_ = renamePath(done[i].to, done[i].from)
			}
			return legacy
		}
		done = append(done, moved{from: from, to: to})
	}
	if len(done) > 0 {
		log.Printf("[desktop] 已迁移数据库文件 %s -> %s", legacy, target)
	}
	return target
}
