package server

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	ndaylib "github.com/Quneice/CTF-PEA/nday"
)

const runnablePoc = `#!/usr/bin/env python3
import argparse
import json

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True)
    ap.add_argument("--proxy", default="")
    ap.add_argument("--timeout", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    ap.parse_args()
    print(json.dumps({"vulnerable": True, "evidence": "fixture"}))

if __name__ == "__main__":
    main()
`

func ndayRunFixture(t *testing.T) (*Server, *ndaylib.Store, int64, *ndaylib.Poc) {
	t.Helper()
	m, err := NewManager(t.TempDir(), "")
	if err != nil {
		t.Skipf("manager unavailable: %v", err)
	}
	t.Cleanup(func() { m.Close() })
	ctx, cancel := context.WithCancel(context.Background())
	s := New(ctx, m, t.TempDir(), t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		cancel()
		s.Close()
	})
	st := s.ensureNday()
	if st == nil {
		t.Fatal("nday store unavailable")
	}
	task, err := m.pg.CreateTask("nday run fixture", "run a fixture poc", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Assets().AddAgentScope(task.ID, "root_domain", "example.com", "test", "manual"); err != nil {
		t.Fatal(err)
	}
	v := ndaylib.StaticValidate(runnablePoc)
	if !v.OK {
		t.Fatalf("fixture POC invalid: %+v", v)
	}
	poc, err := st.CreatePoc(0, "run fixture", runnablePoc, "manual", "", "", ndaylib.PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	return s, st, task.ID, poc
}

func TestNdayRunAskRuleSeeded(t *testing.T) {
	s, _, _, _ := ndayRunFixture(t)
	rules, err := s.m.pg.ListInterceptRules()
	if err != nil {
		t.Fatal(err)
	}
	for _, rule := range rules {
		if rule.MatchTarget == "tool_name" && rule.Pattern == "nday_run_poc" {
			if rule.Action != "ask" {
				t.Fatalf("rule action = %q, want ask", rule.Action)
			}
			return
		}
	}
	t.Fatal("nday_run_poc ask rule not seeded")
}

func TestRunPocRejectsNotReady(t *testing.T) {
	s, st, taskID, _ := ndayRunFixture(t)
	bad := runnablePoc + "\nimport subprocess\n"
	v := ndaylib.StaticValidate(bad)
	poc, err := st.CreatePoc(0, "bad", bad, "ai", "", "", ndaylib.PocLanguagePython, v)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.runNdayPoc(context.Background(), poc.ID, taskID, "http://127.0.0.1:1", 0); err == nil {
		t.Fatal("invalid POC was allowed to run")
	}
	if runs, _ := st.ListPocRuns(ndaylib.PocRunFilter{PocID: poc.ID, Page: 1, PageSize: 10}); len(runs) != 0 {
		t.Fatalf("invalid POC created a run: %+v", runs)
	}
}

func TestRunPocRejectsOutOfScopeTarget(t *testing.T) {
	s, st, taskID, poc := ndayRunFixture(t)
	if _, err := s.runNdayPoc(context.Background(), poc.ID, taskID, "http://evil.example.net/", 0); err == nil || !strings.Contains(err.Error(), "scope") {
		t.Fatalf("out-of-scope target error = %v", err)
	}
	if runs, _ := st.ListPocRuns(ndaylib.PocRunFilter{PocID: poc.ID, Page: 1, PageSize: 10}); len(runs) != 0 {
		t.Fatalf("out-of-scope target created a run: %+v", runs)
	}
}

func TestRunPocRejectsBadTarget(t *testing.T) {
	s, _, taskID, poc := ndayRunFixture(t)
	for _, target := range []string{
		"example.com", "http://a.example.com,http://b.example.com", "ftp://example.com/x", "http://a.example.com http://b.example.com",
	} {
		if _, err := s.runNdayPoc(context.Background(), poc.ID, taskID, target, 0); err == nil {
			t.Fatalf("bad target accepted: %q", target)
		}
	}
}

func TestRunPocRecordsResult(t *testing.T) {
	if _, err := exec.LookPath("python"); err != nil {
		if _, err := exec.LookPath("python3"); err != nil {
			t.Skip("python unavailable")
		}
	}
	s, st, taskID, poc := ndayRunFixture(t)
	python, err := exec.LookPath("python")
	if err != nil {
		python, _ = exec.LookPath("python3")
	}
	if err := s.m.pg.SetSetting(settingPythonInterp, python); err != nil {
		t.Fatal(err)
	}
	res, err := s.runNdayPoc(context.Background(), poc.ID, taskID, "http://127.0.0.1:1", 0)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != ndaylib.RunVulnerable || !res.Vulnerable || res.Evidence != "fixture" || res.RunID <= 0 {
		t.Fatalf("result = %+v", res)
	}
	runs, err := st.ListPocRuns(ndaylib.PocRunFilter{PocID: poc.ID, Page: 1, PageSize: 10})
	if err != nil || len(runs) != 1 || runs[0].Status != ndaylib.RunVulnerable {
		t.Fatalf("runs = %+v, %v", runs, err)
	}
	got, err := st.GetPoc(poc.ID)
	if err != nil || got.RunCount != 1 {
		t.Fatalf("poc counters = %+v, %v", got, err)
	}
}

func TestRunNucleiPocDispatch(t *testing.T) {
	s, st, taskID, _ := ndayRunFixture(t)
	v := ndaylib.ValidateNucleiYAML(serverTestNuclei)
	if !v.OK {
		t.Fatalf("fixture yaml invalid: %+v", v)
	}
	poc, err := st.CreatePoc(0, "nuclei fixture", serverTestNuclei, "manual", "", "", ndaylib.PocLanguageNuclei, v)
	if err != nil {
		t.Fatal(err)
	}
	stub := filepath.Join(t.TempDir(), "nuclei.exe")
	if err := os.WriteFile(stub, []byte("not a valid executable"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.m.pg.SetSetting("nday.nuclei", stub); err != nil {
		t.Fatal(err)
	}
	s.invalidateNucleiCache()
	res, err := s.runNdayPoc(context.Background(), poc.ID, taskID, "http://127.0.0.1:1", time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != ndaylib.RunError {
		t.Fatalf("status = %q stderr = %s", res.Status, res.Stderr)
	}
}
