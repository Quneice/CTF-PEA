package agent

import (
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func TestEgressWarningForRawTCPTool(t *testing.T) {
	SetGlobalEgressProvider(func() bool { return true })
	defer SetGlobalEgressProvider(nil)

	cases := []struct {
		command string
		want    bool
	}{
		{"ssh root@example.com", true},
		{"cd /tmp && nmap -p80 example.com", true},
		{"fscan -h 10.0.0.1", true},
		{"nc example.com 4444", true},
		{"python3 psexec.py user:pass@host", true},
		{"timeout 5 ssh host", true},
		{"for h in a b; do ssh $h; done", true},
		{"curl https://example.com", false},
		{"echo ssh", false},
		{"grep nmap", false},
		{"ssh -o ProxyCommand='nc -X 5 -x 127.0.0.1:1080 %h %p' host", false},
		{"nmap --proxies http://127.0.0.1:8080 target", false},
		{"fscan -proxy http://127.0.0.1:8080 -h target", false},
		{"curl -x http://127.0.0.1:8080 https://example.com", false},
		{"nc -l 4444", false},
		{"ncat --listen 4444", false},
	}
	for _, tc := range cases {
		got := egressWarningForCommand(tc.command) != ""
		if got != tc.want {
			t.Errorf("egressWarningForCommand(%q) warning=%v, want %v", tc.command, got, tc.want)
		}
	}

	SetGlobalEgressProvider(func() bool { return false })
	if got := egressWarningForCommand("ssh host"); got != "" {
		t.Fatalf("warning without global proxy = %q", got)
	}
}

func TestWithEgressWarningPrependsTextBlock(t *testing.T) {
	res := withEgressWarning(actool.Text("command output"), "warn-here")
	flat := res.Flatten()
	if !strings.HasPrefix(flat, "warn-here") || !strings.HasSuffix(flat, "command output") {
		t.Fatalf("flattened result = %q", flat)
	}
	if res.IsError {
		t.Fatal("warning must not turn a successful result into an error")
	}
	if got := withEgressWarning(actool.Text("out"), ""); got.Flatten() != "out" {
		t.Fatalf("empty warning changed result: %q", got.Flatten())
	}
}

func TestEgressProxyBlockGatedByGlobalProxy(t *testing.T) {
	SetGlobalEgressProvider(func() bool { return true })
	if block := egressProxyBlock(); !strings.Contains(block, "出口代理约束") {
		t.Fatalf("block = %q", block)
	}
	SetGlobalEgressProvider(func() bool { return false })
	if block := egressProxyBlock(); block != "" {
		t.Fatalf("block without global proxy = %q", block)
	}
}
