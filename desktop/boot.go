// desktop/boot.go:进程内组装并启动上游 ARTEX server。
// 装配顺序照搬上游 cmd/artex/main.go:NewManager → server.New → http.Server;
// 信号处理由 Wails 生命周期取代,selfupdate 分支已删除(桌面版禁用)。
package desktop

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/Autumn-27/artex/server"
)

// BootOptions 桌面壳传给 server 的启动参数。
type BootOptions struct {
	Addr      string // 后端监听地址(127.0.0.1:18787)
	DataDir   string // 数据目录(%APPDATA%/artex-desktop)
	ProxyAddr string // 流量代理地址("127.0.0.1:18788";空串禁用)
	SkillDir  string // skills 解压目录
}

// BootHandle 表示一次成功启动的 server 实例。
type BootHandle struct {
	addr string
	srv  *server.Server
	http *http.Server
}

// Addr 返回实际监听地址。
func (h *BootHandle) Addr() string { return h.addr }

// Stop 优雅停止:http.Server.Shutdown 使上游 srv 的 handler 请求自然结束,
// 再经 srv.Close/mgr.Close(boot 内部以 goroutine 注册在 http.Server 关闭链之后)。
func (h *BootHandle) Stop(timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	err := h.http.Shutdown(ctx)
	// 给 srv.Close / mgr.Close 留出执行窗口(上游由 main 的 defer 链完成)。
	time.Sleep(200 * time.Millisecond)
	return err
}

// Boot 启动 ARTEX server 并开始监听。返回的 handle 用 Stop 停止。
func Boot(ctx context.Context, opts BootOptions) (*BootHandle, error) {
	if err := os.MkdirAll(opts.DataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	// SQLite DSN 经 env 注入:上游 NewManager 内部走 pgdb.DSN() 的 env 分支,
	// 避免 diff 上游 manager.go。
	os.Setenv("ARTEX_SQLITE_DSN", sqliteDSN(filepath.Join(opts.DataDir, "artex.db")))

	mgr, err := server.NewManager(opts.DataDir, opts.ProxyAddr)
	if err != nil {
		return nil, fmt.Errorf("NewManager: %w", err)
	}

	srv := server.New(ctx, mgr, opts.SkillDir, opts.DataDir, opts.DataDir)
	httpSrv := &http.Server{
		Addr:    opts.Addr,
		Handler: srv.Handler(),
	}
	go func() {
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			// 监听失败(端口被占等)记录到日志;壳的连接态页会呈现不可用。
			fmt.Println("[desktop] listen:", err)
		}
	}()

	return &BootHandle{addr: opts.Addr, srv: srv, http: httpSrv}, nil
}

// sqliteDSN 构造与 db.sqliteFileDSN 相同形态的文件 DSN(避免导出上游包内部)。
func sqliteDSN(path string) string {
	return "file:" + filepath.ToSlash(path) +
		"?_pragma=journal_mode(WAL)" +
		"&_pragma=busy_timeout(5000)" +
		"&_pragma=foreign_keys(ON)"
}
