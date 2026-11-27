package db

import (
	"testing"
	"time"
)

// TestTaskScopeCheckerMatchesDomainsIPsAndCIDRs pins the hard-boundary matching
// semantics: suffix-safe domains, exact/IP-in-CIDR targets, loopback exemption,
// and CIDR containment (a broader target net is not allowed by a narrower scope).
func TestTaskScopeCheckerMatchesDomainsIPsAndCIDRs(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("scope checker", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	as := d.Assets()
	for _, s := range []struct{ kind, value string }{
		{"root_domain", "example.com"},
		{"cidr", "10.0.0.0/24"},
		{"ip", "192.0.2.10"},
	} {
		if _, err := as.AddAgentScope(tk.ID, s.kind, s.value, "test", "manual"); err != nil {
			t.Fatalf("add scope %s=%s: %v", s.kind, s.value, err)
		}
	}
	checker := as.ScopeChecker(tk.ID)
	if !checker.Enforce() {
		t.Fatal("checker should enforce with explicit network scope")
	}
	cases := []struct {
		target string
		want   bool
	}{
		{"https://api.example.com/login", true},
		{"example.com", true},
		{"notexample.com", false},
		{"evil.example.com.attacker.net", false},
		{"10.0.0.5", true},
		{"http://10.0.0.5:8080/admin", true},
		{"10.0.1.5", false},
		{"192.0.2.10", true},
		{"192.0.2.11", false},
		{"127.0.0.1", true},
		{"localhost:18887", true},
		{"10.0.0.0/24", true},
		{"10.0.0.0/8", false},
		{"evil.com", false},
	}
	for _, tc := range cases {
		got, reason := checker.Check(tc.target)
		if got != tc.want {
			t.Errorf("Check(%q) = %v (%s), want %v", tc.target, got, reason, tc.want)
		}
	}
}

// TestTaskScopeCheckerDisabledWithoutNetworkScope proves tasks that only have
// keyword/ICP scope (or no scope at all) are not artificially blocked.
func TestTaskScopeCheckerDisabledWithoutNetworkScope(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("scope checker empty", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	checker := d.Assets().ScopeChecker(tk.ID)
	if checker.Enforce() {
		t.Fatal("checker must not enforce when the task has no network scope")
	}
	if ok, _ := checker.Check("evil.com"); !ok {
		t.Fatal("unscoped task should not be blocked")
	}
}

// TestTaskScopeCheckerSeesNewScopeAfterRefresh proves newly added scope (e.g. a
// worker inserting a discovered asset) becomes effective without rebuilding the
// agent's tool set.
func TestTaskScopeCheckerSeesNewScopeAfterRefresh(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatalf("sqlite open failed (%v)", err)
	}
	defer d.Close()
	tk, err := d.CreateTask("scope checker refresh", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer d.DeleteTask(tk.ID)
	as := d.Assets()
	if _, err := as.AddAgentScope(tk.ID, "root_domain", "example.com", "test", "manual"); err != nil {
		t.Fatal(err)
	}
	checker := as.ScopeChecker(tk.ID)
	checker.ttl = 5 * time.Millisecond
	if ok, _ := checker.Check("app.discovered.test"); ok {
		t.Fatal("app.discovered.test should be out of scope initially")
	}
	if _, err := as.AddAgentScope(tk.ID, "root_domain", "discovered.test", "test", "agent"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	if ok, reason := checker.Check("app.discovered.test"); !ok {
		t.Fatalf("checker did not refresh after TTL: %s", reason)
	}
}
