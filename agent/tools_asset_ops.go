package agent

import (
	"context"
	"encoding/json"

	actool "github.com/Autumn-27/norma/tool"
	"github.com/Quneice/CTF-PEA/db"
)

// assetOpsArgs is the shared input shape for the read-only asset-ops tools.
type assetOpsArgs struct {
	ID           int64  `json:"id"`
	AssetID      int64  `json:"asset_id"`
	TaskID       int64  `json:"task_id"`
	CompanyID    int64  `json:"company_id"`
	AccessPathID int64  `json:"access_path_id"`
	Status       string `json:"status"`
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
		"列出结构化情报（手机号、邮箱、公司信息、敏感数据等）。可按公司、任务、关联资产、状态过滤。",
		obj(map[string]any{
			"company_id": intp("公司 id（可选）"),
			"task_id":    intp("任务 id（可选）"),
			"asset_id":   intp("关联资产 id（可选）"),
			"status":     str("状态过滤：new|verified|stale 等（可选）"),
			"limit":      intp("返回条数，默认 50，上限 200（可选）"),
			"offset":     intp("分页偏移（可选）"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("list_asset_intel 未启用: AssetStore 未初始化"), nil
			}
			var a assetOpsArgs
			_ = json.Unmarshal(in, &a)
			rows, err := t.as.ListAssetOpsRows("intel_items", db.AssetOpsFilter{
				CompanyID: a.CompanyID, TaskID: a.TaskID, AssetID: a.AssetID, Status: a.Status,
				Limit: assetOpsLimit(a.Limit), Offset: a.Offset,
			})
			if err != nil {
				return actool.Errorf("读取情报失败: " + err.Error()), nil
			}
			return jsonResult(map[string]any{"intel": rows, "count": len(rows)})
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
