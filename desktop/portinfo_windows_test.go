//go:build windows

package desktop

import "testing"

// 中文 Windows netstat -ano -p tcp 的真实输出形态(字段间空白不定)。
const netstatSample = `
活动连接

  协议  本地地址          外部地址        状态           PID
  TCP    127.0.0.1:18787        0.0.0.0:0              LISTENING       43616
  TCP    127.0.0.1:18787        127.0.0.1:54875        ESTABLISHED     43616
  TCP    127.0.0.1:18788        0.0.0.0:0              LISTENING       43616
  TCP    127.0.0.1:54875        127.0.0.1:18787        TIME_WAIT       0
  TCP    192.168.1.5:139        0.0.0.0:0              LISTENING       4
`

// Boot 失败(端口被占)时要告诉用户【谁】占着端口:优先 LISTENING 行的 PID。
func TestPortOwnerFromNetstatPrefersListener(t *testing.T) {
	pid := portOwnerFromNetstat(netstatSample, 18787)
	if pid != 43616 {
		t.Fatalf("pid=%d want 43616", pid)
	}
}

// 端口无人监听(只有 TIME_WAIT 残留)→ 返回 0,错误信息走"无监听进程"分支。
func TestPortOwnerFromNetstatNoListener(t *testing.T) {
	onlyTimewait := `
  协议  本地地址          外部地址        状态           PID
  TCP    127.0.0.1:18787        127.0.0.1:54875        TIME_WAIT       0
`
	if pid := portOwnerFromNetstat(onlyTimewait, 18787); pid != 0 {
		t.Fatalf("pid=%d want 0 (no LISTENING row)", pid)
	}
}

// 端口完全没出现 → 0。
func TestPortOwnerFromNetstatAbsent(t *testing.T) {
	if pid := portOwnerFromNetstat("", 18787); pid != 0 {
		t.Fatalf("pid=%d want 0", pid)
	}
}

// tasklist /FO CSV /NH 行 → 进程名(去掉引号)。
func TestProcessNameFromTasklist(t *testing.T) {
	line := `"CTF-PENTEST.exe","43616","Console","1","84,288 K"`
	if name := processNameFromTasklist(line); name != "CTF-PENTEST.exe" {
		t.Fatalf("name=%q want CTF-PENTEST.exe", name)
	}
	if name := processNameFromTasklist(""); name != "" {
		t.Fatalf("empty line → %q want \"\"", name)
	}
}
