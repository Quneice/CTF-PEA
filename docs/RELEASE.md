# RELEASE — ARTEX Desktop

## 构建

```bash
# 前置:Go(上游 go.mod 版本)、Node + npm、Wails CLI(wails v2)
cd frontend && npm install --legacy-peer-deps && cd ..
wails build -ldflags "-X github.com/Autumn-27/artex/server.BuildVersion=v0.3.30-artex-desktop.1"
# 产物:build/bin/artex-desktop.exe(WebView2 壳,无 CGO,无外部运行时依赖)
```

- 版本号规则:`v<上游tag>-artex-desktop.<序号>`。代码内默认值在
  `server/server.go` 的 `BuildVersion`;发布时以 `-ldflags` 覆盖,两处保持一致。
- 验证版本:启动后 `GET /api/version`(需登录)应返回注入的版本号。
- `server/webui_embed.go`(`//go:build embedui` 标签门控)在桌面构建中**不参与
  编译**,与 Wails 自带的 `frontend/dist` embed 不冲突;上游合并时保留原样即可。

## 数据与目录

| 内容 | 位置 |
|------|------|
| 数据库 | `%APPDATA%/artex-desktop/artex.db`(SQLite WAL) |
| JWT 密钥 | `%APPDATA%/artex-desktop/jwt.key`(首启生成) |
| skills 解压 | `%APPDATA%/artex-desktop/skills`(内嵌资源,版本标记触发重解压) |
| 流量代理 | `127.0.0.1:18788` |
| 后端 API | `127.0.0.1:18787`(仅本机回环) |

全新空库:与 Docker 部署的数据彻底独立,不存在迁移关系。

## 冒烟清单(每次发版过一遍)

1. 干净环境(新 Windows 用户/清空 `%APPDATA%/artex-desktop`)启动:
   - 首启进入 **设置密码** 页;设密码后直接进主界面
   - 重启应用 → 直接进入 **登录** 页;`/api/auth/status` 返回 `initialized:true`
2. **LLM 配置**:新建配置(名称/格式/base_url/model/api_key)→ 测试连通 → 激活
3. **对话**:新建任务 → `/chat` 选任务发消息 → 流式输出可见;断网重连不丢消息
4. **任务**:列表筛选/暂停/恢复;详情三 tab(概览/会话分段/发现)数据正确
5. **漏洞发现**:任务确认的漏洞在 `/findings` 可见、可筛选
6. **运行环境**:设置页面板正确显示 node/npx/python/curl 安装状态
7. 关闭窗口优雅退出:进程结束,数据目录无 `.lock`/`.tmp` 残留;重启正常加载

## 上游合并要点

见 `docs/FORK.md`。合并后必须重跑:

```bash
go test ./db/ ./agent/ ./server/ -count=1
cd frontend && npm test
```

- `db/` 冲突以 **SQLite 方言**为准(`?N` 占位符,禁 `$N`/`::cast`/`FOR UPDATE`)
- `selfupdate` 相关 merge 产物继续禁用/删除
- 上游新增 API 端点:前端在 Phase 2 计划中按页挂接,后端无需改动
