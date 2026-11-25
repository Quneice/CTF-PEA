# CTF-PENTEST 桌面版维护说明

## 架构

桌面版由 Wails v2 壳（Go）+ React SPA（`frontend/`）组成：

- `main.go` / `app.go`：窗口生命周期。Startup 阶段调用 `desktop.Boot` 启动内嵌 server，Shutdown 阶段优雅停止。
- `desktop/`：桌面适配层——数据目录、密钥目录、端口、skills 解压、进程内启动/停止、端口占用诊断。
- `server/`：HTTP/JSON API、SSE 与 MCP 服务端。前端全部走 HTTP/SSE，仅通过 Wails 绑定获取后端地址。
- `db/`：modernc.org/sqlite（纯 Go，WAL），schema 位于 `db/schema.sql`。
- `llmrec/`：LLM 调用记录与在途调用状态。

## 改动边界

| 区域 | 位置 | 说明 |
|------|------|------|
| 数据层 SQLite 化（深改区） | `db/` | PostgreSQL→modernc SQLite，WAL；对外函数签名保持不变 |
| 桌面入口 | `main.go` / `app.go` | Wails 生命周期取代命令行入口 |
| 在线自更新 | `server/update*.go`、`selfupdate` 调用路径 | 桌面版禁用，防止服务端构建覆盖桌面二进制 |
| 前端嵌入 | `server/webui_embed.go` | Wails 自带 assetserver 承载，此路径不参与桌面构建 |
| 数据目录桌面化 | `desktop/paths.go` | `%APPDATA%/CTF-PENTEST`（密钥目录为 `%APPDATA%/CTF-PENTEST-keys`） |
| skills 内嵌解压 | `desktop/skills/` | 首启解压到数据目录下的 `skills/`，版本标记触发重解压 |
| 桌面增量 API | `server/desktop_extras.go` | 新文件，不改存量端点契约 |

除上述区域外，服务端包保持行为稳定，避免桌面端与 Docker/服务端部署出现双份语义。

## 数据与迁移

| 内容 | 位置 |
|------|------|
| SQLite | `%APPDATA%/CTF-PENTEST/ctf-pentest.db`（WAL） |
| skills | `%APPDATA%/CTF-PENTEST/skills` |
| 流量记录 | `%APPDATA%/CTF-PENTEST/` 下 |
| JWT 密钥 | `%APPDATA%/CTF-PENTEST-keys/jwt.key`（首启生成） |

首次启动会把旧版本的桌面数据目录整体迁移到新目录，并把旧数据库文件及其 `-wal`/`-shm` 一并改名。迁移失败（文件占用、权限）时继续使用旧路径，保证数据仍可打开；新旧目录并存时使用新目录、不合并。卸载/重置时删除上述两个目录即可。

## 打包

```bash
wails build
# 产物：build/bin/CTF-PENTEST.exe（WebView2 壳，无 CGO，无外部运行时依赖）
```

前端由 Wails 构建时调用 `frontend:build` 生成，不要手工修改 `frontend/dist`。

## 验证

```bash
go test ./...
cd frontend && npm test && npm run build
wails build
```

桌面冒烟：确认 18887 端口空闲（另一项目 artex-desktop 使用 18787/18788，不冲突），在干净用户目录下双击 `build/bin/CTF-PENTEST.exe`，完成初始化→登录→仪表盘；再检查 `%APPDATA%/CTF-PENTEST/ctf-pentest.db` 与 `%APPDATA%/CTF-PENTEST-keys/jwt.key` 已生成。
