//go:build windows

package tunproxy

import (
	"context"
	"strings"
)

// ResolveLocalListenerProcesses resolves each requested local TCP port to the
// owning process via netstat + tasklist. Missing ports or names fail closed.
func ResolveLocalListenerProcesses(ctx context.Context, runner CommandRunner, ports []int) (map[int]LocalProcess, error) {
	if len(ports) == 0 {
		return map[int]LocalProcess{}, nil
	}
	if runner == nil {
		runner = ExecRunner{}
	}
	ns, err := runner.Run(ctx, "netstat", "-ano")
	if err != nil {
		return nil, Errorf(CodeLocalProxyProcessUnresolved, "查询本地监听端口失败: %v", err)
	}
	listeners := ParseNetstatListeners(string(ns))
	for _, port := range ports {
		if _, ok := listeners[port]; !ok {
			return nil, Errorf(CodeLocalProxyProcessUnresolved, "本地代理端口 %d 未找到监听进程", port)
		}
	}
	tl, err := runner.Run(ctx, "tasklist", "/FO", "CSV", "/NH")
	if err != nil {
		return nil, Errorf(CodeLocalProxyProcessUnresolved, "查询本地进程名失败: %v", err)
	}
	names := ParseTasklistCSV(string(tl))
	out := map[int]LocalProcess{}
	for _, port := range ports {
		pid := listeners[port]
		name := strings.TrimSpace(names[pid])
		if name == "" {
			return nil, Errorf(CodeLocalProxyProcessUnresolved, "本地代理端口 %d 的进程名未解析 (PID %d)", port, pid)
		}
		out[port] = LocalProcess{Name: name}
	}
	return out, nil
}
