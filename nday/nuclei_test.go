package nday

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestResolveNucleiPathPrefersSaved(t *testing.T) {
	dir := t.TempDir()
	saved := filepath.Join(dir, "saved.exe")
	env := filepath.Join(dir, "env.exe")
	for _, path := range []string{saved, env} {
		if err := os.WriteFile(path, []byte("stub"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("CTF_PENTEST_NUCLEI", env)
	if got := ResolveNucleiPath(saved); got != saved {
		t.Fatalf("saved path = %q, want %q", got, saved)
	}
}

func TestResolveNucleiPathUsesEnv(t *testing.T) {
	dir := t.TempDir()
	env := filepath.Join(dir, "env.exe")
	if err := os.WriteFile(env, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CTF_PENTEST_NUCLEI", env)
	if got := ResolveNucleiPath(""); got != env {
		t.Fatalf("env path = %q, want %q", got, env)
	}
}

func TestResolveNucleiPathMissing(t *testing.T) {
	t.Setenv("CTF_PENTEST_NUCLEI", filepath.Join(t.TempDir(), "missing.exe"))
	if got := ResolveNucleiPath(""); got != "" {
		// A machine-wide nuclei on PATH or at a default location is acceptable;
		// only assert that an explicitly bad setting never becomes the binary.
		if filepath.Base(got) == "missing.exe" {
			t.Fatalf("missing saved path returned: %q", got)
		}
	}
}

func TestBuildNucleiArgs(t *testing.T) {
	got := BuildNucleiArgs("C:/pocs/x.yaml", "http://target/", 30*time.Second, "")
	want := []string{"-u", "http://target/", "-t", "C:/pocs/x.yaml", "-j", "-silent", "-nc",
		"-timeout", "30", "-retries", "1", "-duc"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("args = %#v, want %#v", got, want)
	}

	withProxy := BuildNucleiArgs("/pocs/x.yaml", "http://target/", 45*time.Second, "http://127.0.0.1:18888")
	wantProxy := []string{"-u", "http://target/", "-t", "/pocs/x.yaml", "-j", "-silent", "-nc",
		"-timeout", "45", "-retries", "1", "-duc", "-proxy", "http://127.0.0.1:18888"}
	if !reflect.DeepEqual(withProxy, wantProxy) {
		t.Fatalf("proxy args = %#v, want %#v", withProxy, wantProxy)
	}

	clamped := BuildNucleiArgs("x.yaml", "t", 200*time.Second, "")
	if clamped[8] != "120" {
		t.Fatalf("timeout not clamped: %#v", clamped)
	}
	if def := BuildNucleiArgs("x.yaml", "t", 0, ""); def[8] != "30" {
		t.Fatalf("default timeout = %q", def[8])
	}
}

func TestParseNucleiJSONL(t *testing.T) {
	stdout := `[INF] some log line
{"template-id":"ND003_yindazhihui","matcher-name":"delay","matched-at":"http://target/x","host":"target","info":{"name":"SQL 注入","severity":"high"}}

{"template-id":"ND004_other","matcher-name":"word","matched-at":"http://target/y","host":"target","info":{"name":"RCE","severity":"critical"}}
{"matched-at":"http://target/z"}
not json
`
	got := ParseNucleiJSONL(stdout)
	if len(got) != 2 {
		t.Fatalf("matches = %+v", got)
	}
	if got[0].TemplateID != "ND003_yindazhihui" || got[0].Name != "SQL 注入" ||
		got[0].Severity != "high" || got[0].MatchedAt != "http://target/x" || got[0].MatcherName != "delay" {
		t.Fatalf("first match = %+v", got[0])
	}
	if got[1].TemplateID != "ND004_other" {
		t.Fatalf("second match = %+v", got[1])
	}
}

func TestParseNucleiJSONLEmpty(t *testing.T) {
	for _, stdout := range []string{"", "  \n", "[INF] no findings\n"} {
		if got := ParseNucleiJSONL(stdout); len(got) != 0 {
			t.Fatalf("stdout %q parsed %+v", stdout, got)
		}
	}
}
