package nday

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	maxPocBytes = 64 << 10
	maxPocLines = 1500
)

// ValidationResult is the static check outcome stored with every POC.
type ValidationResult struct {
	OK       bool     `json:"ok"`
	Errors   []string `json:"errors,omitempty"`
	Warnings []string `json:"warnings,omitempty"`
}

type forbiddenRule struct {
	re  *regexp.Regexp
	msg string
}

var forbiddenRules = []forbiddenRule{
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+subprocess\b`), "禁止使用 subprocess（必须由平台受控 runner 执行）"},
	{regexp.MustCompile(`os\.system\s*\(`), "禁止使用 os.system"},
	{regexp.MustCompile(`os\.popen\s*\(`), "禁止使用 os.popen"},
	{regexp.MustCompile(`(^|[^\w.])eval\s*\(`), "禁止使用 eval"},
	{regexp.MustCompile(`(^|[^\w.])exec\s*\(`), "禁止使用 exec"},
	{regexp.MustCompile(`compile\s*\(`), "禁止使用 compile"},
	{regexp.MustCompile(`__import__`), "禁止使用 __import__"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+ctypes\b`), "禁止使用 ctypes"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+requests\b`), "禁止使用 requests（只能用 Python 标准库）"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+socket\b`), "禁止直接使用 socket（用 urllib/http.client）"},
	{regexp.MustCompile(`shutil\.rmtree|os\.remove\s*\(|os\.unlink\s*\(|os\.rmdir\s*\(`), "禁止删除/清理文件"},
	{regexp.MustCompile(`open\s*\([^)]*['"][wax]`), "禁止文件写入"},
	{regexp.MustCompile(`Path\s*\([^)]*\)\s*\.write_(?:text|bytes)`), "禁止文件写入"},
	{regexp.MustCompile(`https?://`), "禁止硬编码 URL；目标只能通过 --target 传入"},
	{regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`), "禁止硬编码 IP；目标只能通过 --target 传入"},
}

// StaticValidate enforces the generated-POC contract before a POC can become
// runnable. It is deliberately conservative: false positives are fixed by
// editing the POC, false negatives would mean executing unreviewed code.
func StaticValidate(code string) ValidationResult {
	var out ValidationResult
	addErr := func(format string, args ...any) {
		out.Errors = append(out.Errors, fmt.Sprintf(format, args...))
	}
	if strings.TrimSpace(code) == "" {
		addErr("POC 代码为空")
	}
	if len(code) > maxPocBytes {
		addErr("POC 超过 %d 字节上限", maxPocBytes)
	}
	if lines := strings.Count(code, "\n") + 1; lines > maxPocLines {
		addErr("POC 超过 %d 行上限", maxPocLines)
	}
	required := []struct{ needle, msg string }{
		{"argparse", "缺少 argparse 参数解析"},
		{"--target", "缺少 --target 参数"},
		{"--proxy", "缺少 --proxy 参数（录制流量必需）"},
		{"--json", "缺少 --json 输出开关"},
		{`"vulnerable"`, "缺少 JSON 输出键 vulnerable"},
		{`"evidence"`, "缺少 JSON 输出键 evidence"},
	}
	for _, r := range required {
		if !strings.Contains(code, r.needle) {
			addErr("%s", r.msg)
		}
	}
	for _, rule := range forbiddenRules {
		if rule.re.MatchString(code) {
			addErr("%s", rule.msg)
		}
	}
	if !strings.Contains(code, "--timeout") {
		out.Warnings = append(out.Warnings, "未实现 --timeout；平台会强制进程超时，但建议 POC 自己设置请求超时")
	}
	if !strings.Contains(code, "def main") {
		out.Warnings = append(out.Warnings, "未发现 main()；请确认脚本入口清晰")
	}
	out.OK = len(out.Errors) == 0
	return out
}
