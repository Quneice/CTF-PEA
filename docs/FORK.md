# ARTEX Desktop 二次开发说明

## 基线

- 上游:https://github.com/RuoJi6/ARTEX(remote 名 `upstream`)
- 基线:**tag v0.3.30**(commit 6997a46)
- 工作分支:`desktop-phase1`
- 许可证:AGPL-3.0(衍生分发须同协议开源)

## 二开改动边界

除以下列出的文件外,上游 Go 包保持零改动(以 `git diff upstream/main -- .` 审查):

| 改动 | 位置 | 说明 |
|------|------|------|
| 数据层 SQLite 化(获准深改区) | `db/` | PostgreSQL→modernc SQLite,WAL;函数签名不变 |
| 入口移交 Wails 壳 | `cmd/artex/` 删除 | 由 `main.go`/`app.go` 取代 |
| 禁用在线自更新 | `server/update*.go`、selfupdate 调用路径 | 防止官方构建覆盖二开版 |
| 前端嵌入 | `server/webui_embed.go` | Wails 自带 assetserver 承载,此路径不再使用 |
| 数据目录桌面化 | `config/` | `%APPDATA%/artex-desktop` |
| skills 内嵌解压 | `desktop/skills/`(自仓库根移入)| 新增适配层,首启解压到 `%APPDATA%/artex-desktop/skills` |
| 增量 API | `server/desktop_extras.go` | 新文件,不动存量端点契约 |

## 上游合并方法

```bash
git fetch upstream --tags
git merge upstream/main        # 或指定 tag
```

- `db/` 之外:正常 merge,冲突以上游为准(我们不改)
- `db/` 之内:冲突逐个人工裁定,**SQLite 方言为准**
- `selfupdate` 恢复调用与 `cmd/artex` 的 merge 产物:继续禁用/删除
- 节奏:需要上游新功能时按 tag 合并,不自动追

## 打包

`wails build` → `build/bin/artex-desktop.exe`(WebView2 壳,无 CGO,无外部依赖)。
