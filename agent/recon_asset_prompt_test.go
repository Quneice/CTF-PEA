package agent

import (
	"strings"
	"testing"
)

// Recon runs must always carry the asset-writeback rule: the DB prompt is
// user-editable, so this block is code-owned and cannot be edited away.
func TestReconSystemPromptsEnforceAssetWriteback(t *testing.T) {
	if got := workerSystem("recon", "", "", "", ""); !strings.Contains(got, "资产自动入库") || !strings.Contains(got, "不要等用户要求") {
		t.Fatalf("recon worker prompt missing asset writeback block:\n%s", got)
	}
	if got := chatSystem("recon", "", ""); !strings.Contains(got, "资产自动入库") {
		t.Fatalf("recon chat prompt missing asset writeback block:\n%s", got)
	}
	for _, key := range []string{"worker", "vuln_test", "exploit"} {
		if got := workerSystem(key, "", "", "", ""); strings.Contains(got, "资产自动入库") {
			t.Fatalf("%s prompt unexpectedly contains the recon-only block", key)
		}
	}
}
