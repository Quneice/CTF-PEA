package agent

import "testing"

func TestBashProxyConfigResolve(t *testing.T) {
	var c bashProxyConfig
	addr, ca := c.Resolve("http://mitm:18888", "/mitm.pem")
	if addr != "http://mitm:18888" || ca != "/mitm.pem" {
		t.Fatalf("unset config = (%q, %q), want fallback (mitm)", addr, ca)
	}

	c.Configure("http://capture-forward:1234", "/bundle.pem")
	addr, ca = c.Resolve("http://mitm:18888", "/mitm.pem")
	if addr != "http://capture-forward:1234" || ca != "/bundle.pem" {
		t.Fatalf("configured = (%q, %q), want capture forwarder and bundle", addr, ca)
	}

	// An explicit empty pair (no MITM / no bundle) must not fall back to the
	// old MITM values: SetBashProxy is authoritative once called.
	c.Configure("", "")
	addr, ca = c.Resolve("http://mitm:18888", "/mitm.pem")
	if addr != "" || ca != "" {
		t.Fatalf("explicit empty = (%q, %q), want (\"\", \"\")", addr, ca)
	}
}
