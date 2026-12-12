package server

import (
	"fmt"
	"strings"

	"github.com/Quneice/CTF-PEA/db"
)

// buildAttackTimelineMarkdown renders the normalized attack timeline, access
// paths and privileges for the report. An empty timeline returns "" so reports
// without operational steps keep their old shape.
func (s *Server) buildAttackTimelineMarkdown(taskID int64) (string, error) {
	as := s.assetStore()
	if as == nil {
		return "", fmt.Errorf("database unavailable")
	}
	steps, err := as.ListAssetOpsRows("attack_steps", db.AssetOpsFilter{TaskID: taskID, Limit: 200})
	if err != nil {
		return "", err
	}
	if len(steps) == 0 {
		return "", nil
	}
	paths, err := as.ListAssetOpsRows("access_paths", db.AssetOpsFilter{TaskID: taskID, Limit: 50})
	if err != nil {
		return "", err
	}
	privileges, err := as.ListAssetOpsRows("privileges", db.AssetOpsFilter{TaskID: taskID, Limit: 50})
	if err != nil {
		return "", err
	}

	var b strings.Builder
	b.WriteString("\n## 攻击时间线\n\n")
	fmt.Fprintf(&b, "### 攻击步骤（%d）\n\n", len(steps))
	for i, step := range steps {
		title := attackTimelineSafe(step["title"])
		stepType := attackTimelineSafe(step["step_type"])
		desc := attackTimelineSafe(step["description"])
		line := fmt.Sprintf("%d. **%s** %s", i+1, stepType, title)
		if desc != "" {
			line += " — " + desc
		}
		if at := attackTimelineSafe(step["occurred_at"]); at != "" {
			line += "（" + at + "）"
		}
		b.WriteString(line + "\n")
	}
	if len(paths) > 0 {
		fmt.Fprintf(&b, "\n### 访问路径（%d）\n\n", len(paths))
		for _, p := range paths {
			fmt.Fprintf(&b, "- `%s` (%s) %s/%s 入口#%s → 目标#%s\n",
				attackTimelineSafe(p["name"]), attackTimelineSafe(p["path_type"]),
				attackTimelineSafe(p["status"]), attackTimelineSafe(p["availability"]),
				attackTimelineSafe(p["entry_asset_id"]), attackTimelineSafe(p["target_asset_id"]))
		}
	}
	if len(privileges) > 0 {
		fmt.Fprintf(&b, "\n### 已获权限（%d）\n\n", len(privileges))
		for _, p := range privileges {
			fmt.Fprintf(&b, "- `%s` @ 资产#%s · %s（%s）\n",
				attackTimelineSafe(p["account"]), attackTimelineSafe(p["asset_id"]),
				attackTimelineSafe(p["privilege_level"]), attackTimelineSafe(p["status"]))
		}
	}
	return b.String(), nil
}

// attackTimelineSafe folds attacker-controlled text into one Markdown-safe line.
func attackTimelineSafe(v any) string {
	s := strings.TrimSpace(fmt.Sprint(v))
	if s == "<nil>" || s == "0" {
		return ""
	}
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if r < 0x20 {
			return -1
		}
		return r
	}, s)
	s = strings.ReplaceAll(s, "|", "\\|")
	s = strings.ReplaceAll(s, "`", "\\`")
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 300 {
		s = s[:300]
	}
	return s
}
