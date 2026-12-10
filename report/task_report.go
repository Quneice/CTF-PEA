// task_report.go —— 任务级渗透测试报告（Markdown 渲染，纯函数无 IO）。
// 由 server 在任务进入终态后装配事实并调用；执行摘要由 server 层生成
//（LLM 或模板兜底）后经 Input.Summary 传入，其余章节全部确定性渲染。
package report

import (
	"fmt"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

// TaskReportInput 汇集渲染一份任务级报告所需的全部事实。
type TaskReportInput struct {
	TaskName     string            // 空则按「未命名任务」展示
	Category     string            // 任务分类，可空
	Goal         string            // 任务目标，可空
	Status       string            // 终态：done | failed | timeout
	CreatedAt    time.Time
	CompletedAt  time.Time         // 零值则不展示
	FirstRunAt   time.Time         // 零值则不展示
	RunSeconds   int64             // 活跃运行秒数
	StopReason   string            // 仅 timeout 时有意义，可空
	Summary      string            // 执行摘要；空则用统计兜底句
	Findings     []*db.DBFinding   // 渲染时按严重等级降序排序
	Coverage     *db.Coverage      // 任务范围 × 已测；nil 则省略该章节
	Intelligence []*db.Intelligence // 空（未开启或无记录）则省略该章节
	GeneratedAt  time.Time
}

var taskReportSeverityLabels = []struct{ key, label string }{
	{db.SeverityCritical, "严重"},
	{db.SeverityHigh, "高危"},
	{db.SeverityMedium, "中危"},
	{db.SeverityLow, "低危"},
}

var taskReportCoverageLabels = map[string]string{
	"root_domain": "主域名",
	"subdomain":   "子域名",
	"ip":          "IP",
	"service":     "服务",
	"app":         "应用",
	"endpoint":    "端点",
}

var taskReportIntelLabels = map[string]string{
	"credential":     "凭据",
	"lead":           "线索",
	"sensitive_data": "敏感数据",
}

// TaskReportMarkdown 渲染任务级渗透测试报告。
func TaskReportMarkdown(in TaskReportInput) string {
	items := append([]*db.DBFinding(nil), in.Findings...)
	sortFindingsForExport(items)
	generatedAt := in.GeneratedAt
	if generatedAt.IsZero() {
		generatedAt = time.Now()
	}

	var b strings.Builder
	fmt.Fprintf(&b, "# 渗透测试报告：%s\n\n", nz(in.TaskName, "未命名任务"))

	b.WriteString("## 任务信息\n\n")
	fmt.Fprintf(&b, "- **状态**：%s\n", nz(in.Status, "-"))
	if in.Category != "" {
		fmt.Fprintf(&b, "- **分类**：%s\n", in.Category)
	}
	if in.Goal != "" {
		fmt.Fprintf(&b, "- **目标**：%s\n", in.Goal)
	}
	if !in.CreatedAt.IsZero() {
		fmt.Fprintf(&b, "- **创建时间**：%s\n", in.CreatedAt.Format("2006-01-02 15:04:05"))
	}
	if !in.CompletedAt.IsZero() {
		fmt.Fprintf(&b, "- **完成时间**：%s\n", in.CompletedAt.Format("2006-01-02 15:04:05"))
	}
	if !in.FirstRunAt.IsZero() {
		fmt.Fprintf(&b, "- **首次运行**：%s\n", in.FirstRunAt.Format("2006-01-02 15:04:05"))
	}
	if in.RunSeconds > 0 {
		fmt.Fprintf(&b, "- **活跃运行时长**：%s\n", formatDuration(in.RunSeconds))
	}
	if in.Status == "timeout" && in.StopReason != "" {
		fmt.Fprintf(&b, "- **停止原因**：%s\n", in.StopReason)
	}
	fmt.Fprintf(&b, "- **报告生成**：%s\n\n", generatedAt.Format("2006-01-02 15:04:05"))

	b.WriteString("## 执行摘要\n\n")
	summary := strings.TrimSpace(in.Summary)
	if summary == "" {
		summary = fallbackSummary(items)
	}
	b.WriteString(summary)
	b.WriteString("\n\n")

	b.WriteString("## 漏洞发现")
	fmt.Fprintf(&b, "（%d）\n\n", len(items))
	counts := map[string]int{}
	for _, f := range items {
		counts[f.Severity]++
	}
	if len(items) > 0 {
		var parts []string
		for _, s := range taskReportSeverityLabels {
			if counts[s.key] > 0 {
				parts = append(parts, fmt.Sprintf("%s %d", s.label, counts[s.key]))
			}
		}
		if len(parts) > 0 {
			fmt.Fprintf(&b, "%s。\n\n", strings.Join(parts, "，"))
		}
	}

	if len(items) == 0 {
		b.WriteString("_本次测试未发现漏洞。_\n\n")
	} else {
		for i, f := range items {
			writeTaskReportFinding(&b, i+1, f)
		}
	}

	// coverage 存在且至少有一项数据(分母或分型)时才渲染,空数据省略章节。
	if in.Coverage != nil && (in.Coverage.Denominator > 0 || len(in.Coverage.ByType) > 0) {
		b.WriteString("## 测试覆盖\n\n")
		if in.Coverage.Denominator > 0 {
			fmt.Fprintf(&b, "范围内资产 %d，已测 %d", in.Coverage.Denominator, in.Coverage.Tested)
			if in.Coverage.Pct != nil {
				fmt.Fprintf(&b, "（约 %.0f%%）", *in.Coverage.Pct*100)
			}
			b.WriteString("。\n\n")
		}
		if len(in.Coverage.ByType) > 0 {
			b.WriteString("| 资产类型 | 范围内 | 已测 |\n| --- | --- | --- |\n")
			for _, bt := range in.Coverage.ByType {
				label := nz(taskReportCoverageLabels[bt.Type], bt.Type)
				fmt.Fprintf(&b, "| %s | %d | %d |\n", label, bt.Total, bt.Tested)
			}
			b.WriteString("\n")
		}
	}

	if len(in.Intelligence) > 0 {
		fmt.Fprintf(&b, "## 情报记录（%d）\n\n", len(in.Intelligence))
		for _, item := range in.Intelligence {
			kind := nz(taskReportIntelLabels[item.Kind], nz(item.Kind, "其他"))
			fmt.Fprintf(&b, "- **[%s] %s**", kind, nz(item.Title, "-"))
			if strings.TrimSpace(item.Content) != "" {
				fmt.Fprintf(&b, "：%s", strings.TrimSpace(item.Content))
			}
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}

	return b.String()
}

// writeTaskReportFinding 渲染单条漏洞：元信息 + 摘要 + 证据 + 已有详细报告全文。
func writeTaskReportFinding(b *strings.Builder, idx int, f *db.DBFinding) {
	label := nz(f.Severity, "info")
	for _, s := range taskReportSeverityLabels {
		if s.key == f.Severity {
			label = s.label
			break
		}
	}
	fmt.Fprintf(b, "### %d. [%s] %s\n\n", idx, label, findingTitle(f))
	if f.Endpoint != "" {
		fmt.Fprintf(b, "- **位置**：%s\n", f.Endpoint)
	}
	if f.Parameter != "" {
		fmt.Fprintf(b, "- **参数**：%s\n", f.Parameter)
	}
	if f.Status != "" {
		fmt.Fprintf(b, "- **状态**：%s\n", f.Status)
	}
	if !f.CreatedAt.IsZero() {
		fmt.Fprintf(b, "- **发现时间**：%s\n", f.CreatedAt.Format("2006-01-02 15:04:05"))
	}
	if strings.TrimSpace(f.Summary) != "" {
		fmt.Fprintf(b, "\n%s\n", strings.TrimSpace(f.Summary))
	}
	if strings.TrimSpace(f.Evidence) != "" {
		fmt.Fprintf(b, "\n**证据**：\n\n```\n%s\n```\n", strings.TrimSpace(f.Evidence))
	}
	if strings.TrimSpace(f.Report) != "" {
		fmt.Fprintf(b, "\n%s\n", strings.TrimSpace(f.Report))
	}
	b.WriteString("\n")
}

// fallbackSummary 无 LLM 摘要时的统计兜底句。
func fallbackSummary(items []*db.DBFinding) string {
	if len(items) == 0 {
		return "本次测试完成，未发现漏洞。"
	}
	counts := map[string]int{}
	for _, f := range items {
		counts[f.Severity]++
	}
	var parts []string
	for _, s := range taskReportSeverityLabels {
		if counts[s.key] > 0 {
			parts = append(parts, fmt.Sprintf("%s %d", s.label, counts[s.key]))
		}
	}
	detail := strings.Join(parts, "，")
	if detail == "" {
		return fmt.Sprintf("本次测试完成，共发现 %d 项记录。", len(items))
	}
	return fmt.Sprintf("本次测试完成，共发现 %d 项（%s）。详见下方漏洞发现与证据。", len(items), detail)
}

func formatDuration(seconds int64) string {
	if seconds < 60 {
		return fmt.Sprintf("%d 秒", seconds)
	}
	minutes := seconds / 60
	if minutes < 60 {
		return fmt.Sprintf("%d 分钟", minutes)
	}
	return fmt.Sprintf("%d 小时 %d 分钟", minutes/60, minutes%60)
}

// TaskReportFilename 生成下载文件名：渗透测试报告-<任务名>-<时间戳>.md。
// 任务名中不安全的字符（引号/反斜杠/换行）被去除。
func TaskReportFilename(taskName string, generatedAt time.Time) string {
	name := sanitizeTaskReportName(taskName)
	if name == "" {
		name = "未命名任务"
	}
	stamp := "unknown-time"
	if !generatedAt.IsZero() {
		stamp = generatedAt.Format("20060102-150405")
	}
	return fmt.Sprintf("渗透测试报告-%s-%s.md", name, stamp)
}

func sanitizeTaskReportName(name string) string {
	for _, bad := range []string{"\"", "\\", "\n", "\r", "/", ":"} {
		name = strings.ReplaceAll(name, bad, "")
	}
	return strings.TrimSpace(name)
}
