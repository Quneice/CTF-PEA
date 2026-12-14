package nday

import (
	"fmt"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"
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
	{regexp.MustCompile(`(^|[^\w.])compile\s*\(`), "禁止使用 compile"},
	{regexp.MustCompile(`__import__`), "禁止使用 __import__"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+ctypes\b`), "禁止使用 ctypes"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+requests\b`), "禁止使用 requests（只能用 Python 标准库）"},
	{regexp.MustCompile(`(?m)^\s*(?:import|from)\s+socket\b`), "禁止直接使用 socket（用 urllib/http.client）"},
	{regexp.MustCompile(`shutil\.rmtree|os\.remove\s*\(|os\.unlink\s*\(|os\.rmdir\s*\(`), "禁止删除/清理文件"},
	{regexp.MustCompile(`open\s*\([^)]*['"][wax]`), "禁止文件写入"},
	{regexp.MustCompile(`Path\s*\([^)]*\)\s*\.write_(?:text|bytes)`), "禁止文件写入"},
	{regexp.MustCompile(`https?://`), "禁止硬编码 URL；目标只能通过 --target 传入"},
}

var (
	ipLiteralRe = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	// Product/version tokens copied from real requests ("Chrome/120.0.0.0",
	// "nginx/1.24.0.0") share the IPv4 shape but are header data, never a
	// network target. Blank them before the IP scan; the token requires a
	// name character before the slash, so scheme-relative "//10.0.0.5" and
	// bare literals are still caught.
	versionTokenRe = regexp.MustCompile(`\b[A-Za-z][A-Za-z0-9._+-]*/\d{1,3}(?:\.\d{1,3}){1,3}\b`)
)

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
	if strings.Contains(code, "REPLACE_WITH_") {
		addErr("POC 仍是骨架占位符：请替换所有 REPLACE_WITH_*（PATH 与检测标记）")
	}
	for _, rule := range forbiddenRules {
		if rule.re.MatchString(code) {
			addErr("%s", rule.msg)
		}
	}
	if ipLiteralRe.MatchString(versionTokenRe.ReplaceAllString(code, " ")) {
		addErr("禁止硬编码 IP；目标只能通过 --target 传入")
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

type nucleiTemplateDoc struct {
	ID   string `yaml:"id"`
	Info struct {
		Name     string `yaml:"name"`
		Severity string `yaml:"severity"`
	} `yaml:"info"`
	HTTP     []nucleiRequestDoc `yaml:"http"`
	Requests []nucleiRequestDoc `yaml:"requests"`
}

// nucleiStringList accepts both the scalar (raw: |) and sequence
// (raw: [ ... ]) forms nuclei allows.
type nucleiStringList []string

func (l *nucleiStringList) UnmarshalYAML(node *yaml.Node) error {
	switch node.Kind {
	case yaml.ScalarNode:
		var value string
		if err := node.Decode(&value); err != nil {
			return err
		}
		*l = nucleiStringList{value}
		return nil
	case yaml.SequenceNode:
		var values []string
		if err := node.Decode(&values); err != nil {
			return err
		}
		*l = nucleiStringList(values)
		return nil
	default:
		return fmt.Errorf("expected string or string list")
	}
}

type nucleiRequestDoc struct {
	Raw      nucleiStringList `yaml:"raw"`
	Path     nucleiStringList `yaml:"path"`
	Matchers []map[string]any `yaml:"matchers"`
}

var (
	nucleiIDRe        = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	nucleiAbsoluteURL = regexp.MustCompile(`(?m)^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+https?://`)
	nucleiSeverities  = map[string]bool{"info": true, "low": true, "medium": true, "high": true, "critical": true, "unknown": true}
)

// ValidateNucleiYAML enforces the generated-Nuclei-template contract. Like
// StaticValidate it is conservative: failures are fixed by editing the YAML.
func ValidateNucleiYAML(code string) ValidationResult {
	var out ValidationResult
	addErr := func(format string, args ...any) {
		out.Errors = append(out.Errors, fmt.Sprintf(format, args...))
	}
	if strings.TrimSpace(code) == "" {
		addErr("YAML 代码为空")
		out.OK = false
		return out
	}
	var tmpl nucleiTemplateDoc
	if err := yaml.Unmarshal([]byte(code), &tmpl); err != nil {
		addErr("YAML 解析失败: %v", err)
		out.OK = false
		return out
	}
	if !nucleiIDRe.MatchString(tmpl.ID) {
		addErr("id 缺失或格式非法（只允许字母、数字、.、-、_）")
	}
	if strings.TrimSpace(tmpl.Info.Name) == "" {
		addErr("info.name 不能为空")
	}
	if !nucleiSeverities[tmpl.Info.Severity] {
		addErr("info.severity 必须是 info/low/medium/high/critical/unknown")
	}
	requests := tmpl.HTTP
	if len(requests) == 0 {
		requests = tmpl.Requests
	}
	if len(requests) == 0 {
		addErr("http/requests 不能为空")
	}
	for i, req := range requests {
		if len(req.Raw) == 0 && len(req.Path) == 0 {
			addErr("请求 %d 缺少 raw 或 path", i+1)
		}
		if len(req.Matchers) == 0 {
			addErr("请求 %d 缺少 matchers", i+1)
		}
		for _, raw := range req.Raw {
			if !strings.Contains(raw, "{{Hostname}}") && !strings.Contains(raw, "{{BaseURL}}") {
				addErr("请求 %d 的 raw 必须包含 {{Hostname}} 或 {{BaseURL}}", i+1)
			}
			if nucleiAbsoluteURL.MatchString(raw) {
				addErr("请求 %d 的 raw 首行不能是绝对 URL", i+1)
			}
		}
	}
	out.OK = len(out.Errors) == 0
	return out
}
