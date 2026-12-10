package agent

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
)

func decodeToolInput(t *testing.T, raw string) json.RawMessage {
	t.Helper()
	if !json.Valid([]byte(raw)) {
		t.Fatalf("invalid test JSON: %s", raw)
	}
	return json.RawMessage(raw)
}

func TestScopeTargetsForTool(t *testing.T) {
	cases := []struct {
		name string
		tool string
		in   string
		want []string
	}{
		{"webfetch", "WebFetch", `{"url":"https://api.example.com/login"}`, []string{"https://api.example.com/login"}},
		{
			"deferred pentest tool",
			"ExecuteExtraTool",
			`{"tool_name":"pentest_dir_enum","params":{"target_url":"http://10.1.2.3:8080/","wordlist":"admin\napi\n"}}`,
			[]string{"http://10.1.2.3:8080/"},
		},
		{
			"bash network tool",
			"Bash",
			`{"command":"nmap -sV 10.0.0.5 && curl -sk https://api.example.com/x >/dev/null"}`,
			[]string{"10.0.0.5", "https://api.example.com/x"},
		},
		{"bash package manager", "Bash", `{"command":"apt-get update && npm ci"}`, nil},
		{"bash echo is not a network call", "Bash", `{"command":"echo nmap 10.0.0.5"}`, nil},
		{"non-network tool", "Read", `{"file_path":"/tmp/x"}`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := scopeTargetsForTool(tc.tool, decodeToolInput(t, tc.in))
			for _, want := range tc.want {
				if !slices.Contains(got, want) {
					t.Fatalf("targets = %v, missing %q", got, want)
				}
			}
			if tc.want == nil && len(got) != 0 {
				t.Fatalf("targets = %v, want none", got)
			}
		})
	}
}

type stubScopeChecker struct {
	enforce bool
	blocked map[string]bool
}

func (s stubScopeChecker) Enforce() bool { return s.enforce }
func (s stubScopeChecker) Check(target string) (bool, string) {
	if s.blocked[target] {
		return false, "目标 " + target + " 不在任务 scope 内"
	}
	return true, ""
}

func TestEnforceToolScopeBlocksOutOfScopeTargets(t *testing.T) {
	called := false
	base := actool.Build(actool.Spec{
		Name:   "WebFetch",
		Schema: map[string]any{"type": "object"},
		Run: func(context.Context, json.RawMessage, *actool.ToolContext) (actool.Result, error) {
			called = true
			return actool.Text("ok"), nil
		},
	})
	checker := stubScopeChecker{enforce: true, blocked: map[string]bool{"https://evil.example.net/": true}}
	wrapped := EnforceToolScope([]actool.CoreTool{base}, checker)

	res, err := wrapped[0].Call(context.Background(), decodeToolInput(t, `{"url":"https://evil.example.net/"}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !res.IsError || !strings.Contains(actoolResultText(res), "硬性边界") {
		t.Fatalf("out-of-scope target was not blocked: %+v", res)
	}
	if called {
		t.Fatal("underlying tool must not run when scope check fails")
	}

	res, err = wrapped[0].Call(context.Background(), decodeToolInput(t, `{"url":"https://api.example.com/"}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError || !called {
		t.Fatalf("in-scope target should run: %+v called=%v", res, called)
	}
}

func TestEnforceToolScopeNoopWithoutEnforceableScope(t *testing.T) {
	called := false
	base := actool.Build(actool.Spec{
		Name:   "Bash",
		Schema: map[string]any{"type": "object"},
		Run: func(context.Context, json.RawMessage, *actool.ToolContext) (actool.Result, error) {
			called = true
			return actool.Text("ok"), nil
		},
	})
	wrapped := EnforceToolScope([]actool.CoreTool{base}, stubScopeChecker{enforce: false})
	if _, err := wrapped[0].Call(context.Background(), decodeToolInput(t, `{"command":"nmap 10.9.9.9"}`), nil); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("tool must run when the task has no enforceable scope")
	}
}

func actoolResultText(res actool.Result) string {
	var b strings.Builder
	for _, block := range res.Content {
		b.WriteString(block.Text)
	}
	return b.String()
}
