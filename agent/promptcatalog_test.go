package agent

import (
	"strings"
	"testing"
)

func TestPhasePromptSeeds(t *testing.T) {
	seeds := BuiltinPromptSeeds()
	for _, key := range []string{"recon", "vuln_test", "exploit", "privesc", "lateral", "cleanup"} {
		if strings.TrimSpace(seeds[key]) == "" {
			t.Fatalf("phase prompt %q is empty", key)
		}
	}
	cleanup := seeds["cleanup"]
	for _, want := range []string{"目标日志", "审计", "取证"} {
		if !strings.Contains(cleanup, want) {
			t.Fatalf("cleanup prompt missing %q:\n%s", want, cleanup)
		}
	}
	if !strings.Contains(seeds["recon"], "pentest_param_discover") {
		t.Fatalf("recon prompt missing pentest_param_discover:\n%s", seeds["recon"])
	}
}
