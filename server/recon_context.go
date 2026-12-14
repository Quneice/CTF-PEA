// recon_context.go —— 任务提示词 <recon-context> 情报块的渲染。
// 从主库 recon_records 取记录，按任务 scope 过滤（check==nil 时回退到 7 天内
// 最近 20 条），按目标分组格式化为确定性文本块。同任务缓存渲染结果
// （session-fixed：不随轮次/情报库变化，保护 prompt cache），整体 4KB 封顶并
// 带截断标记。攻击者可控值（响应头/URL 等）做换行折叠与长度截断，防提示词注入。
package server

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Quneice/CTF-PEA/db"
)

const (
	reconCtxFallbackLimit  = 20   // 无 scope 回退时的记录数
	reconCtxFallbackDays   = 7    // 回退的时间窗
	reconCtxMaxBytes       = 4096 // 块字节上限
	reconCtxLinesPerTool   = 12   // 每条记录每个工具的展示条数
	reconCtxScopedTargets  = 12   // scope 路径最多注入的目标数
	reconCtxPerTargetLimit = 4    // scope 路径每个目标取的最新记录数
	reconCtxValueMaxRunes  = 120  // 单个渲染值截断
)

// reconContextCache 按 taskID 缓存已渲染块：planner/worker 每轮重建 system
// prompt，缓存保证同一任务内字节稳定（session-fixed），不随情报库增长漂移。
// 进程生命周期内保留（单块 ≤4KB，量级可忽略）。
var reconContextCache sync.Map // int64 → string

// reconContextCacheReset 仅供测试：清空按任务缓存。
func reconContextCacheReset() {
	reconContextCache.Range(func(k, _ any) bool {
		reconContextCache.Delete(k)
		return true
	})
}

// reconContextBlock 实现 agent.ReconContextProvider；taskID>0 时走按任务缓存。
func (s *Server) reconContextBlock(check func(target string) (bool, string), taskID int64) string {
	if s == nil || s.m == nil {
		return ""
	}
	if taskID > 0 {
		if cached, ok := reconContextCache.Load(taskID); ok {
			return cached.(string)
		}
	}
	block := s.buildReconContextBlock(check)
	if taskID > 0 && block != "" {
		reconContextCache.Store(taskID, block)
	}
	return block
}

// buildReconContextBlock 查库并渲染；scope 路径按目标逐个匹配（DistinctTargets
// 全量 + check），避免多客户/多目标场景下命中的目标被全局最新窗口挤出。
func (s *Server) buildReconContextBlock(check func(target string) (bool, string)) string {
	as := s.m.Assets()
	if as == nil {
		return ""
	}
	rs := as.Recon()

	var records []db.ReconRecord
	if check == nil {
		// 无 scope 回退：7 天内最近记录，不做目标过滤。
		all, err := rs.List("", "", reconCtxFallbackLimit)
		if err != nil {
			return ""
		}
		cutoff := time.Now().UTC().AddDate(0, 0, -reconCtxFallbackDays).Format(time.RFC3339)
		for _, r := range all {
			if r.JobCreatedAt >= cutoff {
				records = append(records, r)
			}
		}
	} else {
		targets, err := rs.DistinctTargets()
		if err != nil {
			return ""
		}
		matched := 0
		for _, t := range targets {
			ok, _ := check(t.Target)
			if !ok {
				continue
			}
			recs, err := rs.List(t.Target, "", reconCtxPerTargetLimit)
			if err != nil || len(recs) == 0 {
				continue
			}
			records = append(records, recs...)
			matched++
			if matched >= reconCtxScopedTargets {
				break
			}
		}
		sort.Slice(records, func(i, j int) bool {
			if records[i].JobCreatedAt != records[j].JobCreatedAt {
				return records[i].JobCreatedAt > records[j].JobCreatedAt
			}
			return records[i].ID > records[j].ID
		})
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
		lines = append(lines, "# "+reconSafe(target)+"（"+reconShortTime(latest.JobCreatedAt)+"）")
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

// reconSafe 把攻击者可控值压成单行安全文本：CR/LF/TAB 折叠为空格（防换行注入
// 在提示词里起新行），超长截断。
func reconSafe(v any) string {
	s := fmt.Sprintf("%v", v)
	if s == "" {
		return ""
	}
	replacer := strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ", "\t", " ")
	s = replacer.Replace(s)
	runes := []rune(s)
	if len(runes) > reconCtxValueMaxRunes {
		return string(runes[:reconCtxValueMaxRunes]) + "…"
	}
	return s
}

// reconToolLines 把一条记录的 summary 渲染为一行要点（按工具定制）。
// 所有插值过 reconSafe：目标是攻击者可控数据的边界。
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
				parts = append(parts, fmt.Sprintf("%s(%s)", reconSafe(m["name"]), reconSafe(m["confidence"])))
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
				parts = append(parts, fmt.Sprintf("%s:%s", reconSafe(m["target"]), reconSafe(m["port"])))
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
					parts = append(parts, fmt.Sprintf("%s(%s)", reconSafe(m["subdomain"]), reconSafe(ip)))
				} else {
					parts = append(parts, reconSafe(m["subdomain"]))
				}
			}
			if len(parts) > 0 {
				return []string{"- 子域：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.param-discover":
		if rows := capAny(r.Summary["rows"], reconCtxLinesPerTool); len(rows) > 0 {
			parts := make([]string, 0, len(rows))
			for _, row := range rows {
				m, ok := row.(map[string]any)
				if !ok {
					continue
				}
				parts = append(parts, fmt.Sprintf("%s(%s)", reconSafe(m["param"]), reconSafe(m["confidence"])))
			}
			if len(parts) > 0 {
				return []string{"- 隐藏参数：" + strings.Join(parts, "、")}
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
				parts = append(parts, fmt.Sprintf("%s(%s)", reconSafe(m["path"]), reconSafe(m["status"])))
			}
			if len(parts) > 0 {
				return []string{"- 目录：" + strings.Join(parts, "、")}
			}
		}
	case "pentest.scan.jsfinder":
		if urls := capAny(r.Summary["urls"], reconCtxLinesPerTool); len(urls) > 0 {
			parts := make([]string, 0, len(urls))
			for _, u := range urls {
				parts = append(parts, reconSafe(u))
			}
			return []string{"- JS 接口：" + strings.Join(parts, "、")}
		}
	case "web.http_headers":
		if code, has := r.Summary["status_code"]; has {
			line := fmt.Sprintf("- HTTP 头：status=%s", reconSafe(code))
			if headers, ok := r.Summary["headers"].(map[string]any); ok {
				keys := make([]string, 0, len(headers))
				for k := range headers {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					line += fmt.Sprintf(" %s=%s", reconSafe(k), reconSafe(headers[k]))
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
