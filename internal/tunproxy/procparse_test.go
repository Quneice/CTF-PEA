package tunproxy

import (
	"context"
	"runtime"
	"testing"
)

func TestParseNetstatListeners(t *testing.T) {
	out := `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1111
  TCP    127.0.0.1:7897         0.0.0.0:0              LISTENING       5678
  TCP    127.0.0.1:7890         0.0.0.0:0              LISTENING       5679
  TCP    [::]:1080              [::]:0                 LISTENING       9999
  TCP    127.0.0.1:5000         127.0.0.1:6000         ESTABLISHED     2222
  UDP    0.0.0.0:5353           *:*                                    3333
  UDP    [::]:5353              *:*                                    3334
`
	got := ParseNetstatListeners(out)
	if len(got) != 4 {
		t.Fatalf("listeners = %v, want 4", got)
	}
	for port, pid := range map[int]uint32{135: 1111, 7897: 5678, 7890: 5679, 1080: 9999} {
		if got[port] != pid {
			t.Errorf("port %d → pid %d, want %d", port, got[port], pid)
		}
	}
	for _, p := range []int{5000, 5353} {
		if _, ok := got[p]; ok {
			t.Errorf("non-TCP-LISTENING port %d captured", p)
		}
	}
}

func TestParseTasklistCSV(t *testing.T) {
	out := `"Image Name","PID","Session Name","Session#","Mem Usage"
"clash-verge.exe","5678","Console","1","12,345 K"
"System","4","Services","0","1,024 K"
`
	got := ParseTasklistCSV(out)
	if got[5678] != "clash-verge.exe" || got[4] != "System" {
		t.Fatalf("tasklist = %v", got)
	}
}

type fakeCommandRunner struct {
	calls []string
	out   map[string][]byte
	err   error
}

func (f *fakeCommandRunner) Run(_ context.Context, name string, _ ...string) ([]byte, error) {
	f.calls = append(f.calls, name)
	if f.err != nil {
		return nil, f.err
	}
	return f.out[name], nil
}

func TestResolveLocalListenerProcessesFixture(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("local listener process resolution is Windows-only")
	}
	runner := &fakeCommandRunner{out: map[string][]byte{
		"netstat":  []byte("  TCP    127.0.0.1:7897         0.0.0.0:0              LISTENING       5678\n"),
		"tasklist": []byte("\"Image Name\",\"PID\",\"Session Name\"\n\"clash-verge.exe\",\"5678\",\"Console\"\n"),
	}}
	got, err := ResolveLocalListenerProcesses(context.Background(), runner, []int{7897})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if got[7897].Name != "clash-verge.exe" {
		t.Fatalf("got = %+v", got)
	}
	if len(runner.calls) != 2 {
		t.Fatalf("runner calls = %v, want one netstat + one tasklist", runner.calls)
	}
	if _, err := ResolveLocalListenerProcesses(context.Background(), runner, []int{7999}); CodeOf(err) != CodeLocalProxyProcessUnresolved {
		t.Fatalf("missing port err = %v, want %s", err, CodeLocalProxyProcessUnresolved)
	}
	emptyRunner := &fakeCommandRunner{out: map[string][]byte{
		"netstat":  []byte("  TCP    127.0.0.1:7897         0.0.0.0:0              LISTENING       5678\n"),
		"tasklist": []byte("\"Image Name\",\"PID\"\n"),
	}}
	if _, err := ResolveLocalListenerProcesses(context.Background(), emptyRunner, []int{7897}); CodeOf(err) != CodeLocalProxyProcessUnresolved {
		t.Fatalf("missing name err = %v, want %s", err, CodeLocalProxyProcessUnresolved)
	}
}
