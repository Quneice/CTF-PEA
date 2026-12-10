// task_report.go —— 任务终态自动生成渗透测试报告（Markdown）。
//
// 任务进入终态（done/failed/timeout）时由 Manager.OnTaskTerminal 触发：
// 装配结构化事实（任务元信息/发现/覆盖度/情报）→ 模板渲染全文 →
// 执行摘要优先由全局 LLM 生成（失败回退统计模板句）→ 落库 task_reports。
// GET /api/report 三态返回（done 内容 / generating JSON / 无记录现算回退），
// download=1 附 attachment 头；POST /api/tasks/{id}/report/generate 手动重生成。
package server

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/report"
)

// taskReportSummaryTimeout 限制单次执行摘要的 LLM 调用时长。
const taskReportSummaryTimeout = 60 * time.Second

const taskReportSummarySystem = `你是渗透测试报告的撰写者。基于给定的任务测试事实，用中文写一段 3-5 句的执行摘要：概括测试是否达成目标、发现漏洞的严重程度分布与最值得关注的风险、以及整体风险结论。只输出摘要正文，不要标题、列表或寒暄。`

// unixTime 把 *time.Time 转成渲染用 time.Time（nil → 零值）。
func unixTime(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return *t
}

// wireTaskReportHooks 把终态回调接到报告生成上（server.New 里调用）。
func (s *Server) wireTaskReportHooks() {
	if s.m == nil {
		return
	}
	s.m.OnTaskTerminal = func(taskID int64, status string) {
		if err := s.generateTaskReport(taskID); err != nil {
			log.Printf("[report] task %d terminal(%s) 报告生成失败: %v", taskID, status, err)
		}
	}
}

// generateTaskReport 为单个任务生成并落库渗透测试报告。幂等：重复调用
// 直接覆盖旧报告行。
func (s *Server) generateTaskReport(taskID int64) error {
	m := s.m
	if m == nil || m.pg == nil {
		return fmt.Errorf("manager 未初始化")
	}
	pt, err := m.pg.GetTask(taskID)
	if err != nil {
		return err
	}
	if pt == nil {
		return fmt.Errorf("任务不存在: %d", taskID)
	}

	findings, cov, intel := s.assembleTaskReportFacts(taskID, pt.ExplorationID)

	if err := m.pg.UpsertTaskReport(taskID, "generating", "", "", ""); err != nil {
		return err
	}
	// 任何 panic 都不能让任务卡在 generating：恢复后落 failed 行。
	defer func() {
		if r := recover(); r != nil {
			_ = m.pg.UpsertTaskReport(taskID, "failed", "", "template", fmt.Sprintf("panic: %v", r))
		}
	}()

	summary, generator := "", "template"
	if prov, _, ok := s.globalProvider(); ok {
		facts := taskReportFactDigest(pt, findings, cov, intel)
		ctx, cancel := context.WithTimeout(context.Background(), taskReportSummaryTimeout)
		msg, _, _, err := prov.Complete(ctx, llm.CompletionRequest{
			System:   []string{taskReportSummarySystem},
			Messages: []llm.Message{llm.UserText(facts)},
		})
		cancel()
		if err != nil {
			log.Printf("[report] task %d LLM 摘要失败，回退模板: %v", taskID, err)
		} else if text := strings.TrimSpace(msg.Text()); text != "" {
			summary, generator = text, "llm"
		}
	}

	input := report.TaskReportInput{
		TaskName:     pt.Name,
		Category:     pt.CategoryName,
		Goal:         pt.Goal,
		Status:       pt.Status,
		CreatedAt:    pt.CreatedAt,
		CompletedAt:  unixTime(pt.CompletedAt),
		FirstRunAt:   unixTime(pt.FirstRunAt),
		RunSeconds:   pt.ActiveRunSeconds,
		StopReason:   pt.StopReason,
		Summary:      summary,
		Findings:     findings,
		Coverage:     cov,
		Intelligence: intel,
		GeneratedAt:  time.Now(),
	}
	md := report.TaskReportMarkdown(input)
	if timeline, err := s.buildAttackTimelineMarkdown(taskID); err != nil {
		log.Printf("[report] task %d 攻击时间线生成失败: %v", taskID, err)
	} else if timeline != "" {
		md += timeline
	}
	return m.pg.UpsertTaskReport(taskID, "done", md, generator, "")
}

// assembleTaskReportFacts 读取报告所需的全部数据；单项失败不阻断整体生成。
func (s *Server) assembleTaskReportFacts(taskID int64, explorationID int64) ([]*db.DBFinding, *db.Coverage, []*db.Intelligence) {
	m := s.m
	findings, err := m.pg.ListFindingsForExport(db.FindingFilter{
		TaskID: strconv.FormatInt(taskID, 10),
	}, nil)
	if err != nil {
		log.Printf("[report] task %d 读取发现失败: %v", taskID, err)
		findings = nil
	}

	var cov *db.Coverage
	if m.assets != nil {
		if c, err := m.assets.TaskCoverage(taskID, explorationID); err == nil {
			cov = c
		}
	}

	var intel []*db.Intelligence
	if page, err := m.pg.ListIntelligence(context.Background(), db.IntelligenceFilter{TaskID: taskID, Limit: 100}); err == nil && page != nil {
		intel = page.Items
	}
	return findings, cov, intel
}

// taskReportFactDigest 把结构化事实压成执行摘要用的简短事实清单。
func taskReportFactDigest(pt *db.Task, findings []*db.DBFinding, cov *db.Coverage, intel []*db.Intelligence) string {
	var b strings.Builder
	fmt.Fprintf(&b, "任务：%s（状态 %s）\n", taskNameOrUnnamed(pt.Name), pt.Status)
	if pt.Goal != "" {
		fmt.Fprintf(&b, "目标：%s\n", pt.Goal)
	}
	counts := map[string]int{}
	for _, f := range findings {
		counts[f.Severity]++
	}
	fmt.Fprintf(&b, "发现 %d 项：严重 %d、高危 %d、中危 %d、低危 %d\n",
		len(findings), counts["critical"], counts["high"], counts["medium"], counts["low"])
	for i, f := range findings {
		if i >= 10 {
			fmt.Fprintf(&b, "…另有 %d 项略\n", len(findings)-10)
			break
		}
		title := f.Name
		if title == "" {
			title = f.VulnClass
		}
		fmt.Fprintf(&b, "- [%s] %s（%s）\n", f.Severity, title, nzStr(f.Endpoint))
	}
	if cov != nil && cov.Denominator > 0 {
		fmt.Fprintf(&b, "覆盖：范围内资产 %d，已测 %d\n", cov.Denominator, cov.Tested)
	}
	for _, item := range intel {
		fmt.Fprintf(&b, "- 情报[%s] %s\n", item.Kind, nzStr(item.Title))
	}
	return b.String()
}

// serveTaskReportMarkdown 以（可选 attachment 的）text/markdown 写出报告。
func (s *Server) serveTaskReportMarkdown(w http.ResponseWriter, download bool, filename, md string) {
	if download {
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`,
			sanitizeFilename(filename), url.PathEscape(filename)))
	} else {
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(md))
}

// postGenerateTaskReport 手动触发生成（仅终态任务）。
func (s *Server) postGenerateTaskReport(w http.ResponseWriter, r *http.Request) {
	n, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, 400, "invalid task id")
		return
	}
	pt, err := s.m.pg.GetTask(n)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	if pt == nil {
		writeErr(w, 404, "task not found")
		return
	}
	if !db.IsTerminal(pt.Status) {
		writeErr(w, 409, "任务尚未结束；报告将在任务结束后自动生成")
		return
	}
	if err := s.m.pg.UpsertTaskReport(n, "generating", "", "", ""); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	go func() {
		if err := s.generateTaskReport(n); err != nil {
			log.Printf("[report] task %d 手动生成失败: %v", n, err)
		}
	}()
	writeJSON(w, 200, map[string]any{"status": "generating"})
}

func taskNameOrUnnamed(name string) string {
	if strings.TrimSpace(name) == "" {
		return "未命名任务"
	}
	return name
}

func nzStr(s string) string {
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return s
}
