// desktop/boot.go:进程内组装并启动 CTF-PENTEST server。
// 装配顺序照搬命令行入口:NewManager → server.New → http.Server;
// 信号处理由 Wails 生命周期取代,selfupdate 分支已删除(桌面版禁用)。
package desktop

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/server"
)

// BootOptions 桌面壳传给 server 的启动参数。
type BootOptions struct {
	Addr      string // 后端监听地址(默认 127.0.0.1:18887)
	DataDir   string // 数据目录(%APPDATA%/CTF-PENTEST)
	DBPath    string // SQLite 文件路径(空=DataDir/ctf-pentest.db)
	KeyDir    string // JWT 密钥目录(必须在工作区根之外,防 /api/workspace 拉走;空=沿用 DataDir)
	ProxyAddr string // 流量代理地址(默认 127.0.0.1:18888;空串禁用)
	SkillDir  string // skills 解压目录
}

// BootHandle 表示一次成功启动的 server 实例。
type BootHandle struct {
	cancel context.CancelFunc
	addr   string
	srv    *server.Server
	mgr    *server.Manager
	http   *http.Server
	tools  *ToolServiceHandle
}

// Addr 返回实际监听地址。
func (h *BootHandle) Addr() string { return h.addr }

// Manager 暴露进程内 server.Manager（桌面绑定如专用浏览器启动器需要
// 操作流量捕获开关与代理地址）。
func (h *BootHandle) Manager() *server.Manager { return h.mgr }

// Stop 优雅停止,顺序照搬上游 main:先取消运行上下文(中止 agent/任务,
// AbortShutdown 语义由 cancel 无 cause 近似),再 http.Server.Shutdown 排空
// 在途请求,最后 srv.Close → mgr.Close(关代理/SQLite)。
func (h *BootHandle) Stop(timeout time.Duration) error {
	h.cancel()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	err := h.http.Shutdown(ctx)
	h.srv.Close()
	if h.mgr != nil {
		if derr := h.mgr.DisableTun(ctx); derr != nil {
			log.Printf("[desktop] disable tun: %v", derr)
		}
	}
	if merr := h.mgr.Close(); err == nil {
		err = merr
	}
	if h.tools != nil {
		toolCtx, toolCancel := context.WithTimeout(context.Background(), timeout)
		if terr := h.tools.Stop(toolCtx); err == nil {
			err = terr
		}
		toolCancel()
	}
	return err
}

// Boot 启动 CTF-PENTEST server 并开始监听。返回的 handle 用 Stop 停止。
// 同步预绑定端口:被占时立即报错,而不是壳报 ready 后所有请求失败。
func Boot(ctx context.Context, opts BootOptions) (*BootHandle, error) {
	// 必须最先做:后续 NewManager/server.New 的 python/curl 探测和运行期 norma 的
	// Bash/MCP 子进程都靠这个隐藏控制台继承,否则 GUI 进程每 spawn 一个控制台
	// 程序就闪一个黑框(见 console_windows.go)。
	HideChildConsoleWindows()
	if err := os.MkdirAll(opts.DataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	keyDir := opts.KeyDir
	if keyDir == "" {
		keyDir = opts.DataDir
	}
	if err := os.MkdirAll(keyDir, 0o755); err != nil {
		return nil, fmt.Errorf("create key dir: %w", err)
	}
	// SQLite DSN 经 env 注入:NewManager 内部走 pgdb.DSN() 的 env 分支,
	// 避免 diff manager.go。
	dbPath := opts.DBPath
	if dbPath == "" {
		dbPath = filepath.Join(opts.DataDir, dbFileName)
	}
	os.Setenv("CTF_PENTEST_SQLITE_DSN", sqliteDSN(dbPath))

	mgr, err := server.NewManager(opts.DataDir, opts.ProxyAddr)
	if err != nil {
		return nil, fmt.Errorf("NewManager: %w", err)
	}

	// 统一出口：把进程环境的 HTTP(S)_PROXY/ALL_PROXY 指向本地动态转发器。
	// 之后拉起的 Bash/MCP/sidecar 子进程以及使用 http.DefaultTransport 的
	// client 都会默认经全局代理出网；LLM 由 llmhttp 显式 Proxy=nil 例外。
	server.InstallEgressEnv(mgr.ForwardProxyAddr())
	// 原始 TCP 告警与提示词约束只在配置了全局代理时启用。
	agent.SetGlobalEgressProvider(func() bool {
		return strings.TrimSpace(mgr.GlobalProxy()) != ""
	})

	// The sidecar is optional: a missing binary must not block CTF-P startup.
	tools, toolErr := StartToolService(ctx, ToolsDataDir(), false, mgr.ForwardProxyAddr(), mgr.TunDNSStatePath())
	if toolErr != nil {
		log.Printf("[desktop] 渗透工具服务未启动: %v", toolErr)
	}

	// 派生可取消 ctx:上游由信号触发 shutdown(AbortShutdown);桌面由 Stop 触发。
	runCtx, cancel := context.WithCancel(ctx)
	srv := server.New(runCtx, mgr, opts.SkillDir, opts.DataDir, keyDir)
	// 敏感信息后台扫描：流量响应 + 工具产物的自动提取不依赖 sidecar 是否启动。
	srv.StartIntelScan()
	if tools != nil {
		if err := srv.SetPentestTools("http://"+tools.Addr(), tools.AdminToken(), tools.MCPToken()); err != nil {
			log.Printf("[desktop] 渗透工具代理配置失败: %v", err)
			_ = tools.Stop(context.Background())
			tools = nil
		} else {
			ensureCtx, ensureCancel := context.WithTimeout(ctx, 10*time.Second)
			if err := srv.EnsurePentestToolsMCP(ensureCtx, "http://"+tools.Addr()+"/mcp", tools.MCPToken()); err != nil {
				log.Printf("[desktop] 渗透工具 MCP 注册失败: %v", err)
			}
			ensureCancel()
			// 侦察工作台：后台把 sidecar 侦察 job 同步进主库 recon_records。
			srv.StartReconSync()
		}
	}

	ln, err := net.Listen("tcp", opts.Addr)
	if err != nil {
		cancel()
		if tools != nil {
			_ = tools.Stop(context.Background())
		}
		if cerr := mgr.Close(); cerr != nil {
			err = fmt.Errorf("%w (close manager: %v)", err, cerr)
		}
		// 端口被占时把占用者写进错误:前端失败页直接显示"谁占的",不再猜
		// (Phase2.1 backlog #18 诊断半边;windows 下经 netstat+tasklist 查)。
		if port, perr := net.ResolveTCPAddr("tcp", opts.Addr); perr == nil && port.Port > 0 {
			if holder := portHolderInfo(port.Port); holder != "" {
				err = fmt.Errorf("%w(占用者: %s)", err, holder)
			}
		}
		return nil, fmt.Errorf("listen %s: %w", opts.Addr, err)
	}

	httpSrv := &http.Server{
		Addr:    opts.Addr,
		Handler: srv.Handler(),
	}
	go func() {
		if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
			// Serve 期的意外错误记录到日志;壳的连接态页会呈现不可用。
			fmt.Println("[desktop] serve:", err)
		}
	}()

	return &BootHandle{cancel: cancel, addr: ln.Addr().String(), srv: srv, mgr: mgr, http: httpSrv, tools: tools}, nil
}

// sqliteDSN 构造与 db.sqliteFileDSN 相同形态的文件 DSN(避免导出上游包内部)。
func sqliteDSN(path string) string {
	return "file:" + filepath.ToSlash(path) +
		"?_pragma=journal_mode(WAL)" +
		"&_pragma=busy_timeout(5000)" +
		"&_pragma=foreign_keys(ON)"
}
