package agent

import (
	"fmt"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Quneice/CTF-PEA/db"
)

const (
	assetOpsContextMaxBytes = 4096
	assetOpsSummaryMaxRunes = 500
)

// AssetOpsContextProvider is wired by the server to a per-task cached renderer.
// It returns the full <asset-ops-context> block (or "").
var AssetOpsContextProvider func(taskID int64) string

// assetOpsContextBlock appends the provider's block to a system prompt. It is
// session-fixed: the server caches per task, and the renderer sorts every list.
func assetOpsContextBlock(taskID int64) string {
	if AssetOpsContextProvider == nil || taskID <= 0 {
		return ""
	}
	return AssetOpsContextProvider(taskID)
}

// BuildAssetSummary renders the short {{.AssetSummary}} variable used by planner
// and main-agent prompt templates.
func BuildAssetSummary(as *db.AssetStore, taskID int64) string {
	assets := assetOpsTaskAssets(as, taskID, 0)
	if len(assets) == 0 {
		return ""
	}
	typeCounts := map[string]int{}
	online := map[string]int{"online": 0, "offline": 0, "unknown": 0}
	activity := map[string]int{"high": 0, "medium": 0, "low": 0, "unknown": 0}
	position := map[string]int{"external": 0, "internal": 0, "unknown": 0}
	for _, a := range assets {
		typeCounts[a.Type]++
		online[assetOpsBucket(a.OnlineStatus, "online", "offline")]++
		activity[assetOpsBucket(a.ActivityLevel, "high", "medium", "low")]++
		position[assetOpsBucket(a.NetworkPosition, "external", "internal")]++
	}
	var parts []string
	for _, k := range []string{"root_domain", "subdomain", "ip", "service", "endpoint", "app"} {
		if typeCounts[k] > 0 {
			parts = append(parts, fmt.Sprintf("%s:%d", k, typeCounts[k]))
		}
	}
	for _, k := range []string{"online", "offline", "unknown"} {
		parts = append(parts, fmt.Sprintf("%s:%d", k, online[k]))
	}
	for _, k := range []string{"high", "medium", "low"} {
		if activity[k] > 0 {
			parts = append(parts, "activity_"+k+":"+fmt.Sprint(activity[k]))
		}
	}
	for _, k := range []string{"external", "internal"} {
		if position[k] > 0 {
			parts = append(parts, k+":"+fmt.Sprint(position[k]))
		}
	}
	out := strings.Join(parts, " ")
	if utf8.RuneCountInString(out) > assetOpsSummaryMaxRunes {
		out = string([]rune(out)[:assetOpsSummaryMaxRunes])
	}
	return out
}

// BuildAssetOpsContext renders the bounded <asset-ops-context> block: status,
// activity, network position, category distribution, key assets, recent access
// paths, privileges and footholds for one task.
func BuildAssetOpsContext(as *db.AssetStore, taskID int64) string {
	assets := assetOpsTaskAssets(as, taskID, 200)
	if len(assets) == 0 {
		return ""
	}
	typeCounts := map[string]int{}
	online := map[string]int{"online": 0, "offline": 0, "unknown": 0}
	activity := map[string]int{"high": 0, "medium": 0, "low": 0, "unknown": 0}
	position := map[string]int{"external": 0, "internal": 0, "unknown": 0}
	privilegesTotal, footholdsTotal, pathsTotal := 0, 0, 0
	top := make([]*db.Asset, 0, 8)
	for _, a := range assets {
		typeCounts[a.Type]++
		online[assetOpsBucket(a.OnlineStatus, "online", "offline")]++
		activity[assetOpsBucket(a.ActivityLevel, "high", "medium", "low")]++
		position[assetOpsBucket(a.NetworkPosition, "external", "internal")]++
		privilegesTotal += a.PrivilegeCount
		footholdsTotal += a.FootholdCount
		pathsTotal += a.AccessPathCount
		if len(top) < 8 && (a.OnlineStatus != "" || a.PrivilegeCount > 0 || a.FootholdCount > 0 || a.AccessPathCount > 0) {
			top = append(top, a)
		}
	}

	var b strings.Builder
	b.WriteString("# 资产运营摘要（任务 #")
	b.WriteString(fmt.Sprint(taskID))
	b.WriteString("）\n")
	b.WriteString("资产：")
	b.WriteString(assetOpsTypeLine(typeCounts))
	b.WriteString("\n在线：")
	b.WriteString(fmt.Sprintf("online %d / offline %d / unknown %d", online["online"], online["offline"], online["unknown"]))
	b.WriteString("\n活跃度：")
	b.WriteString(fmt.Sprintf("high %d / medium %d / low %d / unknown %d",
		activity["high"], activity["medium"], activity["low"], activity["unknown"]))
	b.WriteString("\n网络位置：")
	b.WriteString(fmt.Sprintf("external %d / internal %d / unknown %d",
		position["external"], position["internal"], position["unknown"]))
	b.WriteString(fmt.Sprintf("\n运营对象：路径 %d / 权限 %d / 据点 %d\n", pathsTotal, privilegesTotal, footholdsTotal))

	if cats, err := as.TaskCategoryCounts(taskID); err == nil && len(cats) > 0 {
		var parts []string
		for i, c := range cats {
			if i >= 10 {
				break
			}
			parts = append(parts, fmt.Sprintf("%s:%d", assetOpsSafe(c.Name), c.Count))
		}
		b.WriteString("分类：" + strings.Join(parts, " / ") + "\n")
	}

	if len(top) > 0 {
		b.WriteString("重点资产：\n")
		for _, a := range top {
			label := assetOpsAssetLabel(a)
			cats, _ := as.ListAssetCategoriesForAsset(a.ID)
			catNames := make([]string, 0, len(cats))
			for i, c := range cats {
				if i >= 3 {
					break
				}
				catNames = append(catNames, assetOpsSafe(c.Name))
			}
			catPart := ""
			if len(catNames) > 0 {
				catPart = " 分类=" + strings.Join(catNames, ",")
			}
			b.WriteString(fmt.Sprintf("- %s [%s] %s/%s score=%.1f%s 权限=%d 据点=%d 路径=%d\n",
				label, assetOpsSafe(a.Type), assetOpsSafe(a.OnlineStatus), assetOpsSafe(a.ActivityLevel),
				a.ActivityScore, catPart, a.PrivilegeCount, a.FootholdCount, a.AccessPathCount))
		}
	}

	if paths, err := as.ListAssetOpsRows("access_paths", db.AssetOpsFilter{TaskID: taskID, Limit: 8}); err == nil && len(paths) > 0 {
		b.WriteString("近期访问路径：\n")
		for _, p := range paths {
			b.WriteString(fmt.Sprintf("- [%s] %s (%s) 入口#%v → 目标#%v\n",
				assetOpsSafe(p["status"]), assetOpsSafe(p["name"]), assetOpsSafe(p["path_type"]),
				assetOpsSafe(p["entry_asset_id"]), assetOpsSafe(p["target_asset_id"])))
		}
	}
	if privs, err := as.ListAssetOpsRows("privileges", db.AssetOpsFilter{TaskID: taskID, Limit: 6}); err == nil && len(privs) > 0 {
		b.WriteString("已获权限：\n")
		for _, p := range privs {
			b.WriteString(fmt.Sprintf("- %s@#%v %s (%s)\n",
				assetOpsSafe(p["account"]), assetOpsSafe(p["asset_id"]),
				assetOpsSafe(p["privilege_level"]), assetOpsSafe(p["status"])))
		}
	}
	if footholds, err := as.ListAssetOpsRows("footholds", db.AssetOpsFilter{TaskID: taskID, Limit: 6}); err == nil && len(footholds) > 0 {
		b.WriteString("权限维持：\n")
		for _, f := range footholds {
			b.WriteString(fmt.Sprintf("- %s %s @#%v (%s)\n",
				assetOpsSafe(f["mechanism"]), assetOpsSafe(f["name"]),
				assetOpsSafe(f["asset_id"]), assetOpsSafe(f["status"])))
		}
	}

	const openTag = "<asset-ops-context>\n"
	const closeTag = "\n</asset-ops-context>"
	body := b.String()
	budget := assetOpsContextMaxBytes - len(openTag) - len(closeTag)
	if len(body) > budget {
		body = truncateUTF8(body, budget)
	}
	return openTag + body + closeTag
}

func assetOpsTaskAssets(as *db.AssetStore, taskID int64, limit int) []*db.Asset {
	if as == nil || taskID <= 0 {
		return nil
	}
	if limit <= 0 {
		limit = 500
	}
	assets, err := as.QueryByTask(taskID, "", limit, 0)
	if err != nil {
		return nil
	}
	sort.Slice(assets, func(i, j int) bool { return assets[i].ID < assets[j].ID })
	return assets
}

func assetOpsBucket(v string, allowed ...string) string {
	for _, a := range allowed {
		if v == a {
			return a
		}
	}
	return "unknown"
}

func assetOpsTypeLine(counts map[string]int) string {
	var parts []string
	for _, k := range []string{"root_domain", "subdomain", "ip", "service", "endpoint", "app"} {
		if counts[k] > 0 {
			parts = append(parts, fmt.Sprintf("%s %d", k, counts[k]))
		}
	}
	if len(parts) == 0 {
		return "0"
	}
	return strings.Join(parts, " / ")
}

func assetOpsAssetLabel(a *db.Asset) string {
	for _, v := range []string{a.IP, a.Domain, a.URL, a.AppName, a.ServiceName} {
		if strings.TrimSpace(v) != "" {
			return assetOpsSafe(v)
		}
	}
	return "#" + fmt.Sprint(a.ID)
}

// assetOpsSafe folds attacker-controlled text into one short printable line.
func assetOpsSafe(v any) string {
	s := fmt.Sprint(v)
	if s == "<nil>" || s == "0" {
		return ""
	}
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > 120 {
		s = string([]rune(s)[:120])
	}
	return s
}

func truncateUTF8(s string, max int) string {
	if len(s) <= max {
		return s
	}
	if max <= 0 {
		return ""
	}
	for max > 0 && !utf8.RuneStart(s[max]) {
		max--
	}
	return s[:max]
}
