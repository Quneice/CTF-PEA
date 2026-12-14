package server

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// 回环目标不能送进上游代理：子进程可能没按 NO_PROXY 排除本机，平台自己的
// sidecar/MCP/RPC 若被代理会自环。上游配成不可达地址，证明本地目标仍直连。
func TestDynamicForwardProxyLoopbackHTTPBypassesUpstream(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "loopback-ok")
	}))
	defer target.Close()

	fp, err := newDynamicForwardProxy(func() string { return "http://127.0.0.1:1" })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()
	pu, _ := url.Parse(fp.Addr())
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(pu)}}
	resp, err := client.Get(target.URL)
	if err != nil {
		t.Fatalf("loopback request through forwarder: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != "loopback-ok" {
		t.Fatalf("status=%d body=%q", resp.StatusCode, body)
	}
}

func TestDynamicForwardProxyLoopbackConnectBypassesUpstream(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		buf := make([]byte, 4)
		if _, err := io.ReadFull(c, buf); err == nil {
			_, _ = c.Write([]byte("pong"))
		}
	}()

	fp, err := newDynamicForwardProxy(func() string { return "http://127.0.0.1:1" })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()

	c, err := net.Dial("tcp", strings.TrimPrefix(fp.Addr(), "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	target := ln.Addr().String()
	if _, err := fmt.Fprintf(c, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target); err != nil {
		t.Fatal(err)
	}
	rd := bufio.NewReader(c)
	resp, err := http.ReadResponse(rd, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("CONNECT status = %s", resp.Status)
	}
	if _, err := c.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(rd, buf); err != nil {
		t.Fatal(err)
	}
	if string(buf) != "pong" {
		t.Fatalf("tunnel bytes = %q", buf)
	}
}

func TestDynamicForwardProxyMarksUpstreamFailure(t *testing.T) {
	fp, err := newDynamicForwardProxy(func() string { return "http://127.0.0.1:1" })
	if err != nil {
		t.Fatal(err)
	}
	defer fp.Close()

	req := httptest.NewRequest(http.MethodGet, "http://example.com/", nil)
	rec := httptest.NewRecorder()
	fp.serveHTTP(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", rec.Code)
	}
	if got := rec.Header().Get(EgressErrorHeader); got != EgressProxyUnavailable {
		t.Fatalf("egress header = %q", got)
	}
	if !strings.Contains(rec.Body.String(), "proxy unavailable") {
		t.Fatalf("body = %q", rec.Body.String())
	}
}
