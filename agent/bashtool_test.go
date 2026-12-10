package agent

import (
	"context"
	"encoding/json"
	"runtime"
	"strings"
	"testing"

	actool "github.com/Autumn-27/norma/tool"
	"golang.org/x/text/encoding/simplifiedchinese"
)

func TestProjectBashRunsBashSyntaxOnWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows-specific shell selection")
	}
	if findWindowsBash() == "" {
		t.Skip("Git Bash not installed")
	}
	tool := NewProjectBash(actool.NewBash())
	in, _ := json.Marshal(map[string]any{"command": "echo first && echo second"})
	res, err := tool.Call(context.Background(), in, &actool.ToolContext{WorkingDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError {
		t.Fatalf("unexpected tool error: %s", res.Flatten())
	}
	out := res.Flatten()
	if !strings.Contains(out, "first") || !strings.Contains(out, "second") {
		t.Fatalf("output = %q, want both commands (&& must work)", out)
	}
}

func TestDecodeConsoleOutputFallsBackToGBK(t *testing.T) {
	raw, err := simplifiedchinese.GBK.NewEncoder().Bytes([]byte("中文输出"))
	if err != nil {
		t.Fatal(err)
	}
	if got := decodeConsoleOutput(raw); got != "中文输出" {
		t.Fatalf("decodeConsoleOutput = %q, want 中文输出", got)
	}
}
