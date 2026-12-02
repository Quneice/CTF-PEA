// recon_context.go —— 任务提示词 <recon-context> 情报块的渲染。
// 从主库 recon_records 取近期记录，按任务 scope 过滤（check==nil 时回退到
// 7 天内最近 20 条），按目标分组格式化为确定性的文本块。同输入字节稳定
// （session-fixed，prompt cache 约束），整体 4KB 封顶并带截断标记。
package server

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

const (
	reconCtxFetchLimit    = 40   // 一次取多少条候选记录
	reconCtxFallbackLimit = 20   // 无 scope 回退时的记录数
	reconCtxFallbackDays  = 7    // 回退的时间窗
	reconCtxMaxBytes      = 4096 // 块字节上限
	reconCtxLinesPerTool  = 12   // 每条记录每个工具的展示行数
)

// reconContextBlock 实现 agent.ReconContextProvider。
func (s *Server) reconContextBlock(check func(target string) (bool, string)) string {
	if s == nil || s.m == nil {
		return ""
	}
	as := s.m.Assets()
	if as == nil {
		return ""
	}
	rs := as.Recon()
	records, err := rs.List("", "", reconCtxFetchLimit)
	if err != nil || len(records) == 0 {
		return ""
	}

	if check == nil {
		// 无 scope 回退：7 天内最近记录，不做目标过滤。
		cutoff := time.Now().AddDate(0, 0, -reconCtxFallbackDays).Format(time.RFC3339)
		filtered := records[:0]
		for _, r := range records {
			if len(filtered) >= reconCtxFallbackLimit {
				break
			}
			if r.JobCreatedAt >= cutoff {
				filtered = append(filtered, r)
			}
		}
		records = filtered
	} else {
		filtered := records[:0]
		for _, r := range records {
			if ok, _ := check(r.Target); ok {
				filtered = append(filtered, r)
			}
		}
		records = filtered
	}
	if len(records) == 0 {
		return ""
	}

	var b strings.Builder
	b.WriteString("<recon-context>\n")
	b.WriteString("以下是侦察工作台沉淀的目标情报（手动/AI 扫描结果，已按本任务授权范围匹配）。优先复用这些结论，不要重复扫描；完整历史用 get_recon_results 查询。\n")
	truncated := false
	for _, line := range reconContextLines(records) {
		if b.Len()+len(line)+len("\n已截断：内容超出上限，可用 get_recon_results 查询完整结果。\n</recon-context>\n") > reconCtxMaxBytes {
			truncated = true
			break
		}
		b.WriteString(line)
		b.WriteString("\n")
	}
	if truncated {
		b.WriteString("已截断：内容超出上限，可用 get_recon_results 查询完整结果。\n")
	}
	b.WriteString("</recon-context>\n")
	return b.String()
}

// reconContextLines 把记录按目标分组渲染为确定性文本行（不依赖时钟）。
func reconContextLines(records []db.ReconRecord) []string {
	// 目标聚合：保持记录的新到旧顺序，同目标归一组。
	order := []string{}
	byTarget := map[string][]db.ReconRecord{}
	for _, r := range records {
		if _, seen := byTarget[r.Target]; !seen {
			order = append(order, r.Target)
		}
		byTarget[r.Target] = append(byTarget[r.Target], r)
	}
	var lines []string
	for _, target := range order {
		recs := byTarget[target]
		latest := recs[0]
		lines = append(lines, "# "+target+"（"+reconShortTime(latest.JobCreatedAt)+"）")
		for _, r := range recs {
			toolLines := reconToolLines(r)
			if len(toolLines) == 0 {
				continue
			}
			if len(toolLines) > reconCtxLinesPerTool {
				toolLines = append(toolLines[:reconCtxLinesPerTool], fmt.Sprintf("…共 %d 条", len(toolLines)))
			}
			lines = append(lines, toolLines...)
		}
	}
	return lines
}

// reconToolLines 把一条记录的 summary 渲染为一行要点（按工具定制）。
func reconToolLines(r db.ReconRecord) []string {
	switch r.ToolID {
	case "pentest.scan.web-fingerprint":
		if cms := capAny(r.Summary["detected_cms"], reconCtxLinesPerTool); len(cms) > 0 {
			parts := make([]string, 0, len(cms))
			for _, c := range cms {
				m, ok := c.(map[string]any)
				if !ok {
					continue
				}
				parts = append(parts, fmt.Sprintf("%v(%v)", m["name"], m["confidence"]))
			}
			if len(parts) > 0 {
				return []string{"- 指纹：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.port-scan":
		if ports := capAny(r.Summary["ports"], reconCtxLinesPerTool); len(ports) > 0 {
			parts := make([]string, 0, len(ports))
			for _, p := range ports {
				m, ok := p.(map[string]any)
				if !ok {
					continue
				}
				parts = append(parts, fmt.Sprintf("%v:%v", m["target"], m["port"]))
			}
			if len(parts) > 0 {
				return []string{"- 端口：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.subdomain-enum":
		if rows := capAny(r.Summary["rows"], reconCtxLinesPerTool); len(rows) > 0 {
			parts := make([]string, 0, len(rows))
			for _, row := range rows {
				m, ok := row.(map[string]any)
				if !ok {
					continue
				}
				if ip, _ := m["ip"].(string); ip != "" {
					parts = append(parts, fmt.Sprintf("%v(%v)", m["subdomain"], ip))
				} else {
					parts = append(parts, fmt.Sprintf("%v", m["subdomain"]))
				}
			}
			if len(parts) > 0 {
				return []string{"- 子域：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.dir-enum":
		if rows := capAny(r.Summary["rows"], reconCtxLinesPerTool); len(rows) > 0 {
			parts := make([]string, 0, len(rows))
			for _, row := range rows {
				m, ok := row.(map[string]any)
				if !ok {
					continue
				}
				parts = append(parts, fmt.Sprintf("%v(%v)", m["path"], m["status"]))
			}
			if len(parts) > 0 {
				return []string{"- 目录：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.jsfinder":
		if urls := capAny(r.Summary["urls"], reconCtxLinesPerTool); len(urls) > 0 {
			parts := make([]string, 0, len(urls))
			for _, u := range urls {
				parts = append(parts, fmt.Sprintf("%v", u))
			}
			return []string{"- JS 接口：" + strings.Join(parts, "、")}
		}
	case "web.http_headers":
		if code, has := r.Summary["status_code"]; has {
			line := fmt.Sprintf("- HTTP 头：status=%v", code)
			if headers, ok := r.Summary["headers"].(map[string]any); ok {
				keys := make([]string, 0, len(headers))
				for k := range headers {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					line += fmt.Sprintf(" %v=%v", k, headers[k])
				}
			}
			return []string{line}
		}
	}
	return nil
}

// capAny 截断 []any。
func capAny(v any, n int) []any {
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	if len(arr) > n {
		return arr[:n]
	}
	return arr
}

// reconShortTime RFC3339 → "2006-01-02 15:04"；解析失败原样返回（确定性不变）。
func reconShortTime(s string) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.Format("2006-01-02 15:04")
	}
	return s
}

