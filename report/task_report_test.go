package report

import (
	"strings"
	"testing"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

func sampleTaskInput() TaskReportInput {
	completed := time.Date(2026, 11, 29, 11, 45, 0, 0, time.Local)
	return TaskReportInput{
		TaskName:    "幸福小区",
		Category:    "Web 应用",
		Goal:        "获取 flag",
		Status:      "done",
		CreatedAt:   time.Date(2026, 11, 29, 10, 32, 0, 0, time.Local),
		CompletedAt: completed,
		RunSeconds:  4380,
		Findings: []*db.DBFinding{
			{Severity: db.SeverityMedium, VulnClass: "信息泄露", Name: "目录列表", Endpoint: "http://t/backup/", Parameter: "", Summary: "备份目录可列出", Evidence: "HTTP/1.1 200", Status: db.FindingPending},
			{Severity: db.SeverityCritical, VulnClass: "SQL 注入", Name: "", Endpoint: "http://t/index.php", Parameter: "kw", Summary: "UNION 注入", Evidence: "6 columns", Report: "## 详细报告正文\n复现步骤…", Status: db.FindingConfirmed},
			{Severity: db.SeverityHigh, VulnClass: "弱口令", Name: "后台弱口令", Endpoint: "http://t/admin", Summary: "admin/admin", Evidence: "登录成功", Status: db.FindingConfirmed},
		},
		Coverage: &db.Coverage{
			Enabled:     true,
			ScopeRows:   3,
			Denominator: 8,
			Tested:      6,
			ByType: []db.CoverageByType{
				{Type: "root_domain", Total: 2, Tested: 2},
				{Type: "subdomain", Total: 4, Tested: 3},
				{Type: "service", Total: 2, Tested: 1},
			},
		},
		Intelligence: []*db.Intelligence{
			{IntelligenceInput: db.IntelligenceInput{Kind: "sensitive_data", Title: "flag", Content: "flag{abc}", Status: "confirmed"}},
			{IntelligenceInput: db.IntelligenceInput{Kind: "credential", Title: "后台账号", Content: "admin:admin", Status: "verified"}},
		},
		GeneratedAt: completed,
	}
}

func TestTaskReportMarkdownStructure(t *testing.T) {
	md := TaskReportMarkdown(sampleTaskInput())

	for _, want := range []string{
		"# 渗透测试报告：幸福小区",
		"- **分类**：Web 应用",
		"- **目标**：获取 flag",
		"- **状态**：done",
		"## 执行摘要",
		"## 漏洞发现（3）",
		"### 1. [严重] SQL 注入",
		"### 2. [高危] 后台弱口令",
		"### 3. [中危] 目录列表",
		"- **位置**：http://t/index.php",
		"- **参数**：kw",
		"## 测试覆盖",
		"| 主域名 | 2 | 2 |",
		"| 子域名 | 4 | 3 |",
		"| 服务 | 2 | 1 |",
		"范围内资产 8，已测 6",
		"## 情报记录（2）",
		"[敏感数据] flag",
		"[凭据] 后台账号",
		"## 详细报告正文",
	} {
		if !strings.Contains(md, want) {
			t.Errorf("report missing %q\n---\n%s", want, md)
		}
	}
	// 严重程度排序：SQL 注入(critical)必须在 后台弱口令(high) 之前
	if strings.Index(md, "SQL 注入") > strings.Index(md, "后台弱口令") {
		t.Error("critical finding should appear before high finding")
	}
}

func TestTaskReportMarkdownEvidenceAndDetailReport(t *testing.T) {
	md := TaskReportMarkdown(sampleTaskInput())
	if !strings.Contains(md, "```\n6 columns\n```") {
		t.Errorf("evidence should be fenced verbatim, got:\n%s", md)
	}
	if !strings.Contains(md, "复现步骤…") {
		t.Error("finding detail report body missing")
	}
}

func TestTaskReportMarkdownEmptyFindings(t *testing.T) {
	in := sampleTaskInput()
	in.Findings = nil
	in.Coverage = nil
	in.Intelligence = nil
	md := TaskReportMarkdown(in)
	if !strings.Contains(md, "本次测试未发现漏洞") {
		t.Errorf("empty findings marker missing:\n%s", md)
	}
	if strings.Contains(md, "## 情报记录") {
		t.Error("intelligence section should be omitted when empty")
	}
	if strings.Contains(md, "## 测试覆盖") {
		t.Error("coverage section should be omitted when coverage is nil")
	}

	// coverage 存在但完全无数据(未锚定范围)时同样省略章节。
	in2 := sampleTaskInput()
	in2.Findings = nil
	in2.Intelligence = nil
	in2.Coverage = &db.Coverage{Enabled: true}
	md2 := TaskReportMarkdown(in2)
	if strings.Contains(md2, "## 测试覆盖") {
		t.Errorf("empty coverage section should be omitted:\n%s", md2)
	}
}

func TestTaskReportMarkdownSummaryFallback(t *testing.T) {
	in := sampleTaskInput()
	in.Summary = ""
	md := TaskReportMarkdown(in)
	// 模板兜底摘要必须带统计:发现计数与严重等级分布
	if !strings.Contains(md, "发现 3 项") {
		t.Errorf("fallback summary missing counts:\n%s", md[:600])
	}
	if !strings.Contains(md, "严重 1") || !strings.Contains(md, "高危 1") {
		t.Errorf("fallback summary missing severity counts:\n%s", md[:600])
	}
}

func TestTaskReportFilename(t *testing.T) {
	at := time.Date(2026, 11, 29, 11, 45, 0, 0, time.Local)
	if got := TaskReportFilename("幸福\"小区\\1", at); got != "渗透测试报告-幸福小区1-20261129-114500.md" {
		t.Errorf("filename = %q", got)
	}
	if got := TaskReportFilename("", at); got != "渗透测试报告-未命名任务-20261129-114500.md" {
		t.Errorf("empty-name filename = %q", got)
	}
}
