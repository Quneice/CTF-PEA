package desktop

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// freePort 找一个当前空闲的 TCP 端口(监听即关,存在竞态但测试够用)。
func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("freePort: %v", err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

// waitReachable 等端口可连(后端/代理异步起监听)。
func waitReachable(t *testing.T, port int, d time.Duration) {
	t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 200*time.Millisecond)
		if err == nil {
			c.Close()
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("port %d 不可达", port)
}

// waitRefused 等端口拒绝连接(优雅关闭后监听已释放)。
func waitRefused(t *testing.T, port int, d time.Duration) {
	t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		c, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 200*time.Millisecond)
		if err != nil {
			return
		}
		c.Close()
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("port %d 仍在监听(未释放)", port)
}

// TestBootStopReleasesAPIAndProxyPorts 优雅关闭:Stop 后 API 端口与流量代理端口
// 都必须释放。代理端口由 mgr.Close 负责——它仍开着就说明关闭链没走完
// (Review Focus 钉子 2:窗口关闭时任务被硬杀的反面证据)。
func TestBootStopReleasesAPIAndProxyPorts(t *testing.T) {
	apiPort, proxyPort := freePort(t), freePort(t)
	h, err := Boot(context.Background(), BootOptions{
		Addr:      fmt.Sprintf("127.0.0.1:%d", apiPort),
		DataDir:   t.TempDir(),
		ProxyAddr: fmt.Sprintf("127.0.0.1:%d", proxyPort),
		SkillDir:  "",
	})
	if err != nil {
		t.Fatalf("Boot: %v", err)
	}
	waitReachable(t, apiPort, 10*time.Second)
	waitReachable(t, proxyPort, 10*time.Second)

	stopStart := time.Now()
	if err := h.Stop(5 * time.Second); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	t.Logf("Stop took %v (api=%d proxy=%d)", time.Since(stopStart), apiPort, proxyPort)
	waitRefused(t, apiPort, 3*time.Second)
	waitRefused(t, proxyPort, 3*time.Second)
}

// TestBootPortConflictFails 端口被占时 Boot 必须返回错误(而不是异步监听失败后
// 壳仍报 ready,用户面对一个全请求失败的白壳)。
func TestBootPortConflictFails(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port

	_, err = Boot(context.Background(), BootOptions{
		Addr:      fmt.Sprintf("127.0.0.1:%d", port),
		DataDir:   t.TempDir(),
		ProxyAddr: "",
		SkillDir:  "",
	})
	if err == nil {
		t.Fatal("端口被占时 Boot 应返回错误")
	}
}

// TestBootKeyDirOutsideWorkspace JWT 密钥必须落在独立 keyDir(工作区根可被
// /api/workspace/* 浏览/下载,密钥放里面等于可被拉走铸造永久 token)。
// 旧位置(工作区根)的 jwt.key 由 server.New 迁移到新 keyDir。
func TestBootKeyDirOutsideWorkspace(t *testing.T) {
	dir := t.TempDir()
	keyDir := filepath.Join(dir, "keys")
	if err := os.MkdirAll(keyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "jwt.key"), []byte("legacy-key-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	apiPort := freePort(t)
	h, err := Boot(context.Background(), BootOptions{
		Addr:      fmt.Sprintf("127.0.0.1:%d", apiPort),
		DataDir:   dir,
		KeyDir:    keyDir,
		ProxyAddr: "",
		SkillDir:  "",
	})
	if err != nil {
		t.Fatalf("Boot: %v", err)
	}
	defer h.Stop(3 * time.Second)

	waitReachable(t, apiPort, 10*time.Second)
	if _, err := os.Stat(filepath.Join(keyDir, "jwt.key")); err != nil {
		t.Fatalf("keyDir/jwt.key 不存在: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "jwt.key")); !os.IsNotExist(err) {
		t.Fatalf("工作区根的旧 jwt.key 应被迁移走")
	}
}
