//go:build windows

// Boot 失败(端口被占)时定位占用者:netstat -ano 找 LISTENING 行的 PID,
// tasklist 把 PID 翻译成进程名。错误信息带上它,用户一眼看出"是哪个旧实例/进程
// 占着 18787",不用再猜(Phase2.1 backlog #18 的诊断半边)。
package desktop

import (
	"os/exec"
	"strconv"
	"strings"
)

// portOwnerFromNetstat 从 netstat -ano -p tcp 输出里找监听 port 的 PID。
// 优先 LISTENING 行(占有者);只有 TIME_WAIT 等残留时返回 0(会话残留不算占有)。
func portOwnerFromNetstat(output string, port int) uint32 {
	suffix := ":" + strconv.Itoa(port)
	var fallback uint32
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "TCP" {
			continue
		}
		if !strings.HasSuffix(fields[1], suffix) {
			continue
		}
		pid, err := strconv.ParseUint(fields[len(fields)-1], 10, 32)
		if err != nil {
			continue
		}
		if fields[3] == "LISTENING" {
			return uint32(pid)
		}
		if fallback == 0 {
			fallback = uint32(pid)
		}
	}
	return fallback
}

// processNameFromTasklist 从 tasklist /FO CSV /NH 的一行输出取进程名(去引号)。
func processNameFromTasklist(line string) string {
	line = strings.TrimSpace(line)
	if line == "" || !strings.HasPrefix(line, "\"") {
		return ""
	}
	if end := strings.Index(line[1:], "\""); end >= 0 {
		return line[1 : 1+end]
	}
	return ""
}

// portHolderInfo 返回 "进程名 (PID xxx)";查不到返回空串。
func portHolderInfo(port int) string {
	out, err := exec.Command("netstat", "-ano", "-p", "tcp").CombinedOutput()
	if err != nil {
		return ""
	}
	pid := portOwnerFromNetstat(string(out), port)
	if pid == 0 {
		return ""
	}
	tl, err := exec.Command("tasklist", "/FI", "PID eq "+strconv.FormatUint(uint64(pid), 10), "/FO", "CSV", "/NH").CombinedOutput()
	if err != nil {
		return "PID " + strconv.FormatUint(uint64(pid), 10)
	}
	if name := processNameFromTasklist(string(tl)); name != "" {
		return name + " (PID " + strconv.FormatUint(uint64(pid), 10) + ")"
	}
	return "PID " + strconv.FormatUint(uint64(pid), 10)
}
