package agent

import (
	"context"
	"encoding/json"
	"fmt"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/db"
	"github.com/Quneice/CTF-PEA/internal/intel"
)

// assetOpsArgs is the shared input shape for the read-only asset-ops tools.
type assetOpsArgs struct {
	ID           int64  `json:"id"`
	AssetID      int64  `json:"asset_id"`
	TaskID       int64  `json:"task_id"`
	CompanyID    int64  `json:"company_id"`
	AccessPathID int64  `json:"access_path_id"`
	Status       string `json:"status"`
	IntelType    string `json:"intel_type"`
	Query        string `json:"query"`
	Limit        int    `json:"limit"`
	Offset       int    `json:"offset"`
}

func (a assetOpsArgs) assetID() int64 {
	if a.ID > 0 {
		return a.ID
	}
	return a.AssetID
}

func (t *ToolSet) assetOpsTaskID(a assetOpsArgs) int64 {
	if a.TaskID > 0 {
		return a.TaskID
	}
	return t.taskID
}

func (t *ToolSet) getAsset360Tool() actool.CoreTool {
	return readTool(
		"get_asset_360",
		"读取单个资产的 360 视图：根资产 + 明细 + 状态 + 分类 + DNS/TLS + 访问路径 + 权限/据点 + 情报 + 攻击时间线 + 关系。用于在动手前完整了解一个目标资产。",
		obj(map[string]any{"id": intp("资产 id（必填）")}, "id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("get_asset_360 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset id 必填"), nil
			}
			got, err := t.as.GetAsset360(id)
			if err != nil {
				return actool.Errorf("读取资产 360 失败: " + err.Error()), nil
			}
			return jsonResult(got)
		},
	)
}

func (t *ToolSet) listAssetStatusTool() actool.CoreTool {
	return readTool(
		"list_asset_status",
		"读取单个资产的当前在线/活跃状态（online_status、activity_level、activity_score、检测方式、响应时间）。",
		obj(map[string]any{"asset_id": intp("资产 id（必填）")}, "asset_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_status 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset_id 必填"), nil
			}
			status, err := t.as.GetAssetStatus(id)
			if err != nil {
				return actool.Errorf("读取资产状态失败: " + err.Error()), nil
			}
			if status == nil {
				return jsonResult(map[string]any{"status": nil})
			}
			return jsonResult(status)
		},
	)
}

func (t *ToolSet) listStatusEventsTool() actool.CoreTool {
	return readTool(
		"list_status_events",
		"读取单个资产的在线状态变更历史（最新在前）。",
		obj(map[string]any{
			"asset_id": intp("资产 id（必填）"),
			"limit":    intp("返回条数，默认 50，上限 200（可选）"),
		}, "asset_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_status_events 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset_id 必填"), nil
			}
			events, err := t.as.ListAssetStatusEvents(id, assetOpsLimit(a.Limit))
			if err != nil {
				return actool.Errorf("读取状态历史失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"events": events, "count": len(events)})
		},
	)
}

func (t *ToolSet) listAssetCategoriesTool() actool.CoreTool {
	return readTool(
		"list_asset_categories",
		"读取单个资产已关联的分类（OA/ERP/VPN/网络设备等）。",
		obj(map[string]any{"asset_id": intp("资产 id（必填）")}, "asset_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_categories 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset_id 必填"), nil
			}
			categories, err := t.as.ListAssetCategoriesForAsset(id)
			if err != nil {
				return actool.Errorf("读取资产分类失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"categories": categories, "count": len(categories)})
		},
	)
}

func (t *ToolSet) listAccessPathsTool() actool.CoreTool {
	return readTool(
		"list_access_paths",
		"列出访问路径（跨域/横向），可按任务、涉及资产、状态过滤。返回路径状态、可用性、入口/目标资产、成功/失败计数。",
		obj(map[string]any{
			"task_id":  intp("任务 id（可选，默认当前任务）"),
			"asset_id": intp("只返回涉及该资产的路径（可选）"),
			"status":   str("状态过滤：planned|testing|available|in_use|unstable|failed|expired|closed（可选）"),
			"limit":    intp("返回条数，默认 50，上限 200（可选）"),
			"offset":   intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_access_paths 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("access_paths", db.AssetOpsFilter{
				TaskID: t.assetOpsTaskID(a), AssetID: a.AssetID, Status: a.Status,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取访问路径失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"access_paths": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAccessPathEventsTool() actool.CoreTool {
	return readTool(
		"list_access_path_events",
		"读取指定访问路径的状态变更历史（最新在前）。",
		obj(map[string]any{
			"access_path_id": intp("访问路径 id（必填）"),
			"limit":          intp("返回条数，默认 50，上限 200（可选）"),
		}, "access_path_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_access_path_events 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			if a.AccessPathID <= 0 {
				return actool.Errorf("access_path_id 必填"), nil
			}
			rows, err := t.as.ListAssetOpsRows("access_path_events", db.AssetOpsFilter{
				AccessPathID: a.AccessPathID, Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取路径历史失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"events": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAssetCredentialsTool() actool.CoreTool {
	return readTool(
		"list_asset_credentials",
		"列出凭据库中的用户名/密码/令牌（明文，供复用测试）。可按公司、目标资产、状态过滤。",
		obj(map[string]any{
			"company_id": intp("公司 id（可选）"),
			"asset_id":   intp("目标资产 id（可选）"),
			"status":     str("凭据状态：unknown|valid|invalid|expired（可选）"),
			"limit":      intp("返回条数，默认 50，上限 200（可选）"),
			"offset":     intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_credentials 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("credentials", db.AssetOpsFilter{
				CompanyID: a.CompanyID, AssetID: a.AssetID, Status: a.Status,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取凭据失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"credentials": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAssetPrivilegesTool() actool.CoreTool {
	return readTool(
		"list_asset_privileges",
		"列出已获取的权限（账号、权限级别、获取方式、状态）。可按任务、资产、状态过滤。",
		obj(map[string]any{
			"task_id":  intp("任务 id（可选，默认当前任务）"),
			"asset_id": intp("资产 id（可选）"),
			"status":   str("状态过滤：active|expired|revoked 等（可选）"),
			"limit":    intp("返回条数，默认 50，上限 200（可选）"),
			"offset":   intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_privileges 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("privileges", db.AssetOpsFilter{
				TaskID: t.assetOpsTaskID(a), AssetID: a.AssetID, Status: a.Status,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取权限失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"privileges": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAssetFootholdsTool() actool.CoreTool {
	return readTool(
		"list_asset_footholds",
		"列出权限维持据点（定时任务、反弹 shell、木马等）及其状态。可按任务、资产、状态过滤。",
		obj(map[string]any{
			"task_id":  intp("任务 id（可选，默认当前任务）"),
			"asset_id": intp("资产 id（可选）"),
			"status":   str("状态过滤：active|removed|unknown 等（可选）"),
			"limit":    intp("返回条数，默认 50，上限 200（可选）"),
			"offset":   intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_footholds 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("footholds", db.AssetOpsFilter{
				TaskID: t.assetOpsTaskID(a), AssetID: a.AssetID, Status: a.Status,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取据点失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"footholds": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAttackStepsTool() actool.CoreTool {
	return readTool(
		"list_attack_steps",
		"读取攻击时间线（侦察、初始访问、跨域、横向、提权、维持等步骤）。可按任务、涉及资产过滤。",
		obj(map[string]any{
			"task_id":  intp("任务 id（可选，默认当前任务）"),
			"asset_id": intp("只返回起点或终点涉及该资产的步骤（可选）"),
			"limit":    intp("返回条数，默认 50，上限 200（可选）"),
			"offset":   intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_attack_steps 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("attack_steps", db.AssetOpsFilter{
				TaskID: t.assetOpsTaskID(a), AssetID: a.AssetID,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取攻击时间线失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"steps": rows, "count": len(rows)})
		},
	)
}

func (t *ToolSet) listAssetIntelTool() actool.CoreTool {
	return readTool(
		"list_asset_intel",
		"列出结构化情报（API Key、云凭据、手机号、邮箱、公司、SQL 注入用户数据等）。可按公司、任务、关联资产、类型、状态、关键字过滤。",
		obj(map[string]any{
			"company_id": intp("公司 id（可选）"),
			"task_id":    intp("任务 id（可选）"),
			"asset_id":   intp("关联资产 id（可选）"),
			"intel_type": map[string]any{"type": "string", "enum": intel.Types(), "description": "按类型过滤（可选）"},
			"status":     str("状态过滤：suspected|confirmed|dismissed 等（可选）"),
			"query":      str("按标题/值/来源模糊搜索（可选）"),
			"limit":      intp("返回条数，默认 50，上限 200（可选）"),
			"offset":     intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_intel 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			typ := ""
			if a.IntelType != "" {
				typ = intel.NormalizeType(a.IntelType)
			}
			rows, err := t.as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{
				CompanyID: a.CompanyID, TaskID: a.TaskID, AssetID: a.AssetID,
				Status: a.Status, IntelType: typ, Query: a.Query,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取情报失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"intel": rows, "count": len(rows)})
		},
	)
}

// assetOpsWriteArgs is the shared input shape for the asset-ops write tools.
type assetOpsWriteArgs struct {
	ID           int64   `json:"id"`
	AssetID      int64   `json:"asset_id"`
	TaskID       int64   `json:"task_id"`
	CompanyID    int64   `json:"company_id"`
	AccessPathID int64   `json:"access_path_id"`
	CategoryID   int64   `json:"category_id"`
	CategoryIDs  []int64 `json:"category_ids"`

	Status       string `json:"status"`
	Availability string `json:"availability"`
	Reason       string `json:"reason"`
	Source       string `json:"source"`
	Notes        string `json:"notes"`

	OnlineStatus   string          `json:"online_status"`
	ActivityLevel  string          `json:"activity_level"`
	ActivityScore  float64         `json:"activity_score"`
	CheckMethod    string          `json:"check_method"`
	ResponseTimeMS int             `json:"response_time_ms"`
	Detail         json.RawMessage `json:"detail"`

	RecordType        string `json:"record_type"`
	Value             string `json:"value"`
	Priority          int    `json:"priority"`
	TTL               int    `json:"ttl"`
	ResolvedIPAssetID int64  `json:"resolved_ip_asset_id"`

	PathType              string `json:"path_type"`
	Direction             string `json:"direction"`
	EntryAssetID          int64  `json:"entry_asset_id"`
	EntryZoneID           int64  `json:"entry_zone_id"`
	TargetAssetID         int64  `json:"target_asset_id"`
	TargetZoneID          int64  `json:"target_zone_id"`
	SourceNetworkPosition string `json:"source_network_position"`
	TargetNetworkPosition string `json:"target_network_position"`
	FirstUsedAt           string `json:"first_used_at"`
	LastUsedAt            string `json:"last_used_at"`
	PivotID               int64  `json:"pivot_id"`

	CredentialID   int64           `json:"credential_id"`
	CredentialType string          `json:"credential_type"`
	Account        string          `json:"account"`
	Domain         string          `json:"domain"`
	SecretValue    string          `json:"secret_value"`
	SecretExtra    json.RawMessage `json:"secret_extra"`
	ServiceAssetID int64           `json:"service_asset_id"`
	UseMethod      string          `json:"use_method"`
	Result         string          `json:"result"`
	UsedAt         string          `json:"used_at"`

	PrivilegeLevel          string `json:"privilege_level"`
	AccessMethod            string `json:"access_method"`
	DomainName              string `json:"domain_name"`
	TargetScope             string `json:"target_scope"`
	ObtainedViaAccessPathID int64  `json:"obtained_via_access_path_id"`

	PrivilegeID   int64           `json:"privilege_id"`
	Mechanism     string          `json:"mechanism"`
	Name          string          `json:"name"`
	Location      string          `json:"location"`
	PayloadRef    string          `json:"payload_ref"`
	PayloadSHA256 string          `json:"payload_sha256"`
	Details       json.RawMessage `json:"details"`
	InstalledAt   string          `json:"installed_at"`
	LastCheckinAt string          `json:"last_checkin_at"`
	CleanupSteps  string          `json:"cleanup_steps"`

	StepNo      int             `json:"step_no"`
	StepType    string          `json:"step_type"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	OccurredAt  string          `json:"occurred_at"`
	Evidence    json.RawMessage `json:"evidence"`
	FootholdID  int64           `json:"foothold_id"`

	IntelType      string          `json:"intel_type"`
	SourceURL      string          `json:"source_url"`
	Confidence     float64         `json:"confidence"`
	Sensitivity    string          `json:"sensitivity"`
	RelatedAssetID int64           `json:"related_asset_id"`
	CollectedAt    string          `json:"collected_at"`
	Attributes     json.RawMessage `json:"attributes"`

	SourceAssetID int64           `json:"source_asset_id"`
	SrcAssetID    int64           `json:"src_asset_id"`
	DstAssetID    int64           `json:"dst_asset_id"`
	RelationType  string          `json:"relation_type"`
	Metadata      json.RawMessage `json:"metadata"`
}

func (a assetOpsWriteArgs) assetID() int64 {
	if a.AssetID > 0 {
		return a.AssetID
	}
	return a.ID
}

func (t *ToolSet) assetOpsNotify() {
	if t.notify != nil {
		t.notify()
	}
}

func (t *ToolSet) assetOpsTask(a assetOpsWriteArgs) (int64, error) {
	taskID := a.TaskID
	if taskID == 0 {
		taskID = t.taskID
	}
	if taskID <= 0 {
		return 0, fmt.Errorf("需要 task_id（当前任务上下文不可用）")
	}
	return taskID, nil
}

func (t *ToolSet) assetOpsScope(a assetOpsWriteArgs) (int64, error) {
	taskID := a.TaskID
	if taskID == 0 {
		taskID = t.taskID
	}
	if taskID <= 0 && a.CompanyID <= 0 {
		return 0, fmt.Errorf("需要 task_id 或 company_id")
	}
	return taskID, nil
}

func assetOpsJSONText(raw json.RawMessage, fallback string) string {
	if len(raw) == 0 {
		return fallback
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	return string(raw)
}

func assetOpsJSONMap(raw json.RawMessage) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil
	}
	return m
}

func (t *ToolSet) upsertAssetStatusTool() actool.CoreTool {
	return writeTool(
		"upsert_asset_status",
		"写回资产的在线/活跃状态并记录状态事件。用于探活、人工确认资产是否在线。",
		obj(map[string]any{
			"asset_id":         intp("资产 id（必填）"),
			"online_status":    str("online|offline|unknown"),
			"activity_level":   str("high|medium|low|unknown"),
			"activity_score":   map[string]any{"type": "number", "description": "活跃度分数 0-100（可选）"},
			"check_method":     str("检测方式，如 tcp/http/dns/manual（可选）"),
			"response_time_ms": intp("响应时间毫秒（可选）"),
			"detail":           map[string]any{"type": "object", "description": "附加状态详情（可选）"},
		}, "asset_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("upsert_asset_status 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset_id 必填"), nil
			}
			if _, err := t.assetOpsScope(a); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if err := t.as.SetAssetStatus(db.AssetStatusInput{
				AssetID: id, OnlineStatus: a.OnlineStatus, ActivityLevel: a.ActivityLevel,
				ActivityScore: a.ActivityScore, CheckMethod: a.CheckMethod,
				ResponseTimeMS: a.ResponseTimeMS, Detail: assetOpsJSONMap(a.Detail), Source: "agent",
			}); err != nil {
				return actool.Errorf("写回资产状态失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "asset_id": id})
		},
	)
}

func (t *ToolSet) setAssetCategoryTool() actool.CoreTool {
	return writeTool(
		"set_asset_category",
		"设置资产分类（覆盖式）：OA/ERP/VPN/网络设备等。传入 category_ids 全量替换；空数组表示清空。",
		obj(map[string]any{
			"asset_id":     intp("资产 id（必填）"),
			"category_ids": map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "分类 id 数组（覆盖式）"},
			"category_id":  intp("单个分类 id（可选；category_ids 为空时使用）"),
		}, "asset_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("set_asset_category 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 {
				return actool.Errorf("asset_id 必填"), nil
			}
			if _, err := t.assetOpsScope(a); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			ids := a.CategoryIDs
			if len(ids) == 0 && a.CategoryID > 0 {
				ids = []int64{a.CategoryID}
			}
			if err := t.as.SetAssetCategories(id, ids); err != nil {
				return actool.Errorf("设置资产分类失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "asset_id": id, "category_ids": ids})
		},
	)
}

func (t *ToolSet) recordDNSRecordTool() actool.CoreTool {
	return writeTool(
		"record_dns_record",
		"记录一条 DNS 解析记录（A/AAAA/CNAME/MX 等）。同一 (资产,类型,值,优先级) 重复写入只更新 last_seen。",
		obj(map[string]any{
			"asset_id":             intp("域名资产 id（必填）"),
			"record_type":          str("记录类型：A/AAAA/CNAME/MX/TXT/NS 等"),
			"value":                str("记录值，如 1.2.3.4 或 target.example.com"),
			"priority":             intp("MX/SRV 优先级（可选）"),
			"ttl":                  intp("TTL 秒（可选）"),
			"resolved_ip_asset_id": intp("解析到的 IP 资产 id（可选）"),
			"source":               str("来源，如 dnsx/fofa/manual（可选）"),
		}, "asset_id", "record_type", "value"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_dns_record 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			id := a.assetID()
			if id <= 0 || a.RecordType == "" || a.Value == "" {
				return actool.Errorf("asset_id、record_type、value 必填"), nil
			}
			if _, err := t.assetOpsScope(a); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			dnsID, err := t.as.UpsertDNSRecord(db.DNSRecordInput{
				AssetID: id, RecordType: a.RecordType, Value: a.Value,
				Priority: a.Priority, TTL: a.TTL, ResolvedIPAssetID: a.ResolvedIPAssetID,
				Source: a.Source,
			})
			if err != nil {
				return actool.Errorf("写回 DNS 记录失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": dnsID})
		},
	)
}

func (t *ToolSet) recordAccessPathTool() actool.CoreTool {
	return writeTool(
		"record_access_path",
		"登记一条跨域/横向访问路径（VPN、暴露服务、webshell、隧道、代理、凭据复用等）。同一任务+名称+类型+方向或同一 pivot 会合并。",
		obj(map[string]any{
			"task_id":                 intp("任务 id（可选，默认当前任务）"),
			"name":                    str("路径名称（必填）"),
			"path_type":               str("vpn|exposed_service|web_shell|reverse_shell|tunnel|proxy|credential_reuse|phishing|supply_chain|physical|other"),
			"direction":               str("external_to_internal|internal_to_internal|internal_to_external|other"),
			"entry_asset_id":          intp("入口资产 id（可选）"),
			"entry_zone_id":           intp("入口网络域 id（可选）"),
			"target_asset_id":         intp("目标资产 id（可选）"),
			"target_zone_id":          intp("目标网络域 id（可选）"),
			"source_network_position": str("入口网络位置（可选）"),
			"target_network_position": str("目标网络位置（可选）"),
			"status":                  str("planned|testing|available|in_use|unstable|failed|expired|closed"),
			"availability":            str("available|unavailable|unknown"),
			"credential_id":           intp("使用的凭据 id（可选）"),
			"pivot_id":                intp("关联跳板 id（可选）"),
			"first_used_at":           str("首次使用时间（可选）"),
			"last_used_at":            str("最近使用时间（可选）"),
			"notes":                   str("备注（可选）"),
		}, "name"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_access_path 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsTask(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.Name == "" {
				return actool.Errorf("name 必填"), nil
			}
			id, err := t.as.UpsertAssetAccessPath(db.AssetAccessPathInput{
				TaskID: taskID, Name: a.Name, PathType: a.PathType, Direction: a.Direction,
				EntryAssetID: a.EntryAssetID, EntryZoneID: a.EntryZoneID,
				TargetAssetID: a.TargetAssetID, TargetZoneID: a.TargetZoneID,
				SourceNetworkPosition: a.SourceNetworkPosition, TargetNetworkPosition: a.TargetNetworkPosition,
				Status: a.Status, Availability: a.Availability, CredentialID: a.CredentialID,
				PivotID: a.PivotID, FirstUsedAt: a.FirstUsedAt, LastUsedAt: a.LastUsedAt,
				Notes: a.Notes,
			})
			if err != nil {
				return actool.Errorf("写回访问路径失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) updateAccessPathStatusTool() actool.CoreTool {
	return writeTool(
		"update_access_path_status",
		"更新访问路径的状态/可用性并写一条状态变更事件（成功/失败计数自动维护）。",
		obj(map[string]any{
			"access_path_id": intp("访问路径 id（必填）"),
			"status":         str("planned|testing|available|in_use|unstable|failed|expired|closed"),
			"availability":   str("available|unavailable|unknown"),
			"reason":         str("失败/不稳定原因（可选）"),
			"source":         str("来源，如 agent/probe/manual（可选）"),
		}, "access_path_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("update_access_path_status 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			if a.AccessPathID <= 0 {
				return actool.Errorf("access_path_id 必填"), nil
			}
			if _, err := t.assetOpsScope(a); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if err := t.as.UpdateAssetAccessPathStatus(a.AccessPathID, a.Status, a.Availability, a.Reason, a.Source); err != nil {
				return actool.Errorf("更新访问路径状态失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": a.AccessPathID})
		},
	)
}

func (t *ToolSet) recordAssetCredentialTool() actool.CoreTool {
	return writeTool(
		"record_asset_credential",
		"登记一条可复用凭据（明文密码/令牌，供后续测试直接使用）。按账号+域名+密钥指纹去重。",
		obj(map[string]any{
			"company_id":      intp("公司 id（可选）"),
			"task_id":         intp("任务 id（可选，默认当前任务）"),
			"credential_type": str("password|hash|token|key|cookie 等"),
			"account":         str("账号（可选，令牌类可为空）"),
			"domain":          str("适用域名/IP（可选）"),
			"secret_value":    str("明文密钥/密码/令牌"),
			"secret_extra":    map[string]any{"type": "object", "description": "附加密钥字段（可选）"},
			"target_asset_id": intp("目标资产 id（可选）"),
			"source":          str("来源，如 agent/insert_assets/manual（可选）"),
			"status":          str("unknown|valid|invalid|expired（可选）"),
			"notes":           str("备注（可选）"),
		}, "secret_value"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_asset_credential 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsScope(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.SecretValue == "" {
				return actool.Errorf("secret_value 必填"), nil
			}
			id, err := t.as.UpsertAssetCredential(db.AssetCredentialInput{
				CompanyID: a.CompanyID, FirstTaskID: taskID, CredentialType: a.CredentialType,
				Account: a.Account, Domain: a.Domain, SecretValue: a.SecretValue,
				SecretExtra:   assetOpsJSONText(a.SecretExtra, "{}"),
				TargetAssetID: a.TargetAssetID, Source: a.Source, Status: a.Status, Notes: a.Notes,
			})
			if err != nil {
				return actool.Errorf("写回凭据失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) recordCredentialUsageTool() actool.CoreTool {
	return writeTool(
		"record_credential_usage",
		"记录一次凭据使用（登录/复用）及其结果，用于评估凭据有效性与横向能力。",
		obj(map[string]any{
			"credential_id":    intp("凭据 id（必填）"),
			"task_id":          intp("任务 id（可选，默认当前任务）"),
			"asset_id":         intp("使用凭据的资产 id（可选）"),
			"service_asset_id": intp("具体服务资产 id（可选）"),
			"use_method":       str("使用方式：login/ssh/rdp/token_replay 等（可选）"),
			"result":           str("结果：success/failure/unknown（可选）"),
			"used_at":          str("使用时间（可选，默认当前时间）"),
			"notes":            str("备注（可选）"),
		}, "credential_id"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_credential_usage 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			if a.CredentialID <= 0 {
				return actool.Errorf("credential_id 必填"), nil
			}
			taskID, err := t.assetOpsScope(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if err := t.as.RecordAssetCredentialUsage(db.AssetCredentialUsageInput{
				CompanyID: a.CompanyID, TaskID: taskID, CredentialID: a.CredentialID,
				AssetID: a.AssetID, ServiceAssetID: a.ServiceAssetID,
				UseMethod: a.UseMethod, Result: a.Result, UsedAt: a.UsedAt, Notes: a.Notes,
			}); err != nil {
				return actool.Errorf("记录凭据使用失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true})
		},
	)
}

func (t *ToolSet) upsertAssetPrivilegeTool() actool.CoreTool {
	return writeTool(
		"upsert_asset_privilege",
		"登记/更新已获取的权限（账号、权限级别、获取方式、证据）。同一任务+资产+账号+级别会合并。",
		obj(map[string]any{
			"task_id":                     intp("任务 id（可选，默认当前任务）"),
			"asset_id":                    intp("资产 id（可选，域权限可只填 domain_name）"),
			"credential_id":               intp("关联凭据 id（可选）"),
			"target_scope":                str("host|domain|network（可选）"),
			"domain_name":                 str("域名称（可选）"),
			"account":                     str("账号（必填）"),
			"privilege_level":             str("user|admin|root|system 等（必填）"),
			"access_method":               str("获取方式，如 ssh/web/rce（可选）"),
			"obtained_via_access_path_id": intp("通过哪条访问路径获取（可选）"),
			"status":                      str("active|expired|revoked（可选）"),
			"notes":                       str("备注（可选）"),
		}, "account", "privilege_level"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("upsert_asset_privilege 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsTask(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.Account == "" || a.PrivilegeLevel == "" {
				return actool.Errorf("account、privilege_level 必填"), nil
			}
			id, err := t.as.UpsertAssetPrivilege(db.AssetPrivilegeInput{
				TaskID: taskID, CredentialID: a.CredentialID, AssetID: a.AssetID,
				TargetScope: a.TargetScope, DomainName: a.DomainName, Account: a.Account,
				PrivilegeLevel: a.PrivilegeLevel, AccessMethod: a.AccessMethod,
				ObtainedViaAccessPathID: a.ObtainedViaAccessPathID, Status: a.Status, Notes: a.Notes,
			})
			if err != nil {
				return actool.Errorf("写回权限失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) upsertAssetFootholdTool() actool.CoreTool {
	return writeTool(
		"upsert_asset_foothold",
		"登记/更新权限维持据点（定时任务、反弹 shell、木马、服务等）及其状态与清理步骤。",
		obj(map[string]any{
			"task_id":         intp("任务 id（可选，默认当前任务）"),
			"asset_id":        intp("资产 id（可选）"),
			"privilege_id":    intp("关联权限 id（可选）"),
			"mechanism":       str("cron|systemd|webshell|reverse_shell|trojan|service|other"),
			"name":            str("据点名称（可选）"),
			"location":        str("路径/注册表/服务名（可选）"),
			"payload_ref":     str("载荷引用（可选）"),
			"payload_sha256":  str("载荷哈希（可选）"),
			"details":         map[string]any{"type": "object", "description": "附加详情（可选）"},
			"status":          str("active|removed|unknown（可选）"),
			"installed_at":    str("安装时间（可选）"),
			"last_checkin_at": str("最近回连时间（可选）"),
			"cleanup_steps":   str("清理步骤（可选）"),
			"notes":           str("备注（可选）"),
		}, "mechanism"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("upsert_asset_foothold 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsTask(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			id, err := t.as.UpsertAssetFoothold(db.AssetFootholdInput{
				TaskID: taskID, PrivilegeID: a.PrivilegeID, AssetID: a.AssetID,
				Mechanism: a.Mechanism, Name: a.Name, Location: a.Location,
				PayloadRef: a.PayloadRef, PayloadSHA256: a.PayloadSHA256,
				Details: assetOpsJSONText(a.Details, "{}"), Status: a.Status,
				InstalledAt: a.InstalledAt, LastCheckinAt: a.LastCheckinAt,
				CleanupSteps: a.CleanupSteps, Notes: a.Notes,
			})
			if err != nil {
				return actool.Errorf("写回据点失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) recordAttackStepTool() actool.CoreTool {
	return writeTool(
		"record_attack_step",
		"追加一条攻击时间线步骤（侦察、初始访问、跨域、横向、提权、维持、清理）。",
		obj(map[string]any{
			"task_id":         intp("任务 id（可选，默认当前任务）"),
			"step_no":         intp("步骤序号（可选）"),
			"step_type":       str("recon|initial_access|cross_domain|lateral_move|privilege_escalation|persistence|collection|cleanup|other"),
			"title":           str("步骤标题（必填）"),
			"description":     str("步骤描述（可选）"),
			"source_asset_id": intp("起点资产 id（可选）"),
			"target_asset_id": intp("目标资产 id（可选）"),
			"access_path_id":  intp("关联访问路径 id（可选）"),
			"credential_id":   intp("关联凭据 id（可选）"),
			"privilege_id":    intp("关联权限 id（可选）"),
			"foothold_id":     intp("关联据点 id（可选）"),
			"occurred_at":     str("发生时间（可选，默认当前时间）"),
			"evidence":        map[string]any{"type": "object", "description": "证据（可选）"},
		}, "title"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_attack_step 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsTask(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.Title == "" {
				return actool.Errorf("title 必填"), nil
			}
			id, err := t.as.RecordAssetAttackStep(db.AssetAttackStepInput{
				TaskID: taskID, StepNo: a.StepNo, StepType: a.StepType, Title: a.Title,
				Description: a.Description, SourceAssetID: a.SourceAssetID,
				TargetAssetID: a.TargetAssetID, AccessPathID: a.AccessPathID,
				CredentialID: a.CredentialID, PrivilegeID: a.PrivilegeID,
				FootholdID: a.FootholdID, OccurredAt: a.OccurredAt,
				Evidence: assetOpsJSONText(a.Evidence, "{}"),
			})
			if err != nil {
				return actool.Errorf("写回攻击时间线失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) recordAssetIntelTool() actool.CoreTool {
	return writeTool(
		"record_asset_intel",
		"记录一条结构化情报（API Key、云凭据、手机号、邮箱、公司、SQL 注入用户数据等），可关联资产。自动扫描已覆盖的重复值会去重。",
		obj(map[string]any{
			"company_id": intp("公司 id（可选）"),
			"task_id":    intp("任务 id（可选，默认当前任务）"),
			"intel_type": map[string]any{
				"type": "string", "enum": intel.Types(),
				"description": "分类。SQL 注入等拿到的用户数据用 user_record，value 存 JSON：{\"table\":\"users\",\"columns\":[\"id\",\"phone\"],\"count\":120,\"rows\":[最多3条样例]}；公司用 company，人员用 person，通用密钥用 api_key/cloud_key。",
			},
			"title":            str("情报标题（必填，禁止包含密钥/密码原文）"),
			"value":            str("情报值（必填；user_record 用 JSON 聚合，敏感字段可只留少量样例）"),
			"attributes":       map[string]any{"type": "object", "description": "结构化属性（可选）"},
			"source":           str("来源（可选）"),
			"source_url":       str("来源链接（可选）"),
			"confidence":       map[string]any{"type": "number", "description": "置信度 0-1（可选，默认 1）"},
			"sensitivity":      str("low|medium|high（可选）"),
			"related_asset_id": intp("关联资产 id（可选）"),
			"status":           str("new|verified|stale（可选）"),
			"collected_at":     str("采集时间（可选）"),
		}, "title", "value"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("record_asset_intel 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			taskID, err := t.assetOpsScope(a)
			if err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.Title == "" || a.Value == "" {
				return actool.Errorf("title、value 必填"), nil
			}
			id, err := t.as.RecordAssetIntelItem(db.AssetIntelItemInput{
				CompanyID: a.CompanyID, TaskID: taskID, IntelType: a.IntelType,
				Title: a.Title, Value: a.Value, Attributes: assetOpsJSONText(a.Attributes, "{}"),
				Source: a.Source, SourceURL: a.SourceURL, Confidence: a.Confidence,
				Sensitivity: a.Sensitivity, RelatedAssetID: a.RelatedAssetID,
				Status: a.Status, CollectedAt: a.CollectedAt,
			})
			if err != nil {
				return actool.Errorf("写回情报失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func (t *ToolSet) linkAssetRelationTool() actool.CoreTool {
	return writeTool(
		"link_asset_relation",
		"在两个资产之间建立带类型的关系边（hosts/resolves_to/covers/trusts/uses 等）。",
		obj(map[string]any{
			"src_asset_id":  intp("源资产 id（必填）"),
			"dst_asset_id":  intp("目标资产 id（必填）"),
			"relation_type": str("关系类型，如 hosts/resolves_to/covers/trusts/uses（必填）"),
			"confidence":    map[string]any{"type": "number", "description": "置信度 0-1（可选）"},
			"source":        str("来源（可选）"),
			"metadata":      map[string]any{"type": "object", "description": "附加元数据（可选）"},
		}, "src_asset_id", "dst_asset_id", "relation_type"),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("link_asset_relation 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsWriteArgs
			_ = json.Unmarshal(in, &a)
			if _, err := t.assetOpsScope(a); err != nil {
				return actool.Errorf(err.Error()), nil
			}
			if a.SrcAssetID <= 0 || a.DstAssetID <= 0 || a.RelationType == "" {
				return actool.Errorf("src_asset_id、dst_asset_id、relation_type 必填"), nil
			}
			id, err := t.as.LinkAssetRelation(db.AssetRelationInput{
				CompanyID: a.CompanyID, SrcAssetID: a.SrcAssetID, DstAssetID: a.DstAssetID,
				RelationType: a.RelationType, Confidence: a.Confidence, Source: a.Source,
				Metadata: assetOpsJSONText(a.Metadata, "{}"),
			})
			if err != nil {
				return actool.Errorf("写回资产关系失败: " + err.Error()), nil
			}
			t.assetOpsNotify()
			return jsonResult(map[string]any{"ok": true, "id": id})
		},
	)
}

func assetOpsLimit(limit int) int {
	if limit <= 0 {
		return 50
	}
	if limit > 200 {
		return 200
	}
	return limit
}
