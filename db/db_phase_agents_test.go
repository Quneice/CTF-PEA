package db

import "testing"

func TestPhaseAgentsSeeded(t *testing.T) {
	d := openNetworkTestDB(t)
	keys := []string{"recon", "vuln_test", "exploit", "privesc", "lateral", "cleanup"}
	for _, key := range keys {
		a, err := d.GetAgentByKey(key)
		if err != nil {
			t.Fatalf("GetAgentByKey(%s): %v", key, err)
		}
		if a == nil {
			t.Fatalf("phase agent %s missing", key)
		}
		if a.Role != "worker" {
			t.Fatalf("agent %s role = %q, want worker", key, a.Role)
		}
		if !a.Builtin {
			t.Fatalf("agent %s not builtin", key)
		}
	}
	count := func() int {
		var n int
		if err := d.QueryRow(`SELECT count(*) FROM agents WHERE key IN ('recon','vuln_test','exploit','privesc','lateral','cleanup')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := count(); n != 6 {
		t.Fatalf("phase agents = %d, want 6", n)
	}
	if err := d.seedBuiltins(); err != nil {
		t.Fatalf("repeat seed: %v", err)
	}
	if n := count(); n != 6 {
		t.Fatalf("after repeat seed phase agents = %d, want 6", n)
	}
}
