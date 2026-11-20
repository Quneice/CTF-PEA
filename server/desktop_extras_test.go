package server

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestProbeEnvStructure 只断言探测结果的结构契约:
// - 四个探测项齐全且名字正确
// - found=true 的项带绝对路径与版本首行
// - found=false 的项不带路径/版本(前端据此渲染缺失态)
// 不断言"必须找到"——宿主机装没装是环境属性。
func TestProbeEnvStructure(t *testing.T) {
	env := probeEnv()
	want := map[string]bool{"node": false, "npx": false, "python": false, "curl": false}
	for _, tool := range env {
		if _, ok := want[tool.Name]; !ok {
			t.Fatalf("unexpected tool name %q", tool.Name)
		}
		want[tool.Name] = true
		if tool.Found {
			if tool.Path == "" {
				t.Errorf("%s: found=true 但 Path 为空", tool.Name)
			}
			if tool.Version == "" {
				t.Errorf("%s: found=true 但 Version 为空", tool.Name)
			}
			if strings.ContainsAny(tool.Version, "\r\n") {
				t.Errorf("%s: Version 应为单行首行, got %q", tool.Name, tool.Version)
			}
		} else {
			if tool.Path != "" || tool.Version != "" {
				t.Errorf("%s: found=false 时 Path/Version 应为空, got %q/%q", tool.Name, tool.Path, tool.Version)
			}
		}
	}
	for name, seen := range want {
		if !seen {
			t.Errorf("缺少探测项 %s", name)
		}
	}
}

// TestVersionLineSkipsWarnings 版本首行选择:跳过 WARNING 行,取首个含数字的行;
// 全是 WARNING 时回退末行(curl 的 Debug 警告在首行,版本在后面)。
func TestVersionLineSkipsWarnings(t *testing.T) {
	out := "WARNING: this libcurl is Debug-enabled, do not use in production\nlibcurl 8.5.0 (x86_64-w64-mingw32)\nProtocols: file ftp"
	if got := versionLine(out); got != "libcurl 8.5.0 (x86_64-w64-mingw32)" {
		t.Fatalf("versionLine = %q", got)
	}
	if got := versionLine("v22.11.0"); got != "v22.11.0" {
		t.Fatalf("versionLine = %q", got)
	}
	if got := versionLine(""); got != "" {
		t.Fatalf("versionLine = %q", got)
	}
}

// TestDesktopEnvHandlerShape 端点返回 {tools:[...]} JSON 且每项可反序列化为 EnvTool。
func TestDesktopEnvHandlerShape(t *testing.T) {
	s := &Server{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/api/desktop/env", nil)
	s.desktopEnv(rec, req)
	if rec.Code != 200 {
		t.Fatalf("status = %d", rec.Code)
	}
	var body struct {
		Tools []EnvTool `json:"tools"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("bad json: %v", err)
	}
	if len(body.Tools) < 4 {
		t.Fatalf("tools = %d, want >= 4", len(body.Tools))
	}
}
