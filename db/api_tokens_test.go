package db

import "testing"

func TestAPITokenPrefix(t *testing.T) {
	if APITokenPrefix != "ctf_pentest_mcp_" {
		t.Fatalf("APITokenPrefix = %q, want %q", APITokenPrefix, "ctf_pentest_mcp_")
	}
}
