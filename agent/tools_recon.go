// tools_recon.go —— get_recon_results：查询侦察工作台沉淀的历史情报。
// 数据在主库 recon_records（server 后台从 sidecar 同步），这里只读；过滤参数
// 可组合：target 精确匹配归一化目标、tool_id 限定白名单工具、limit 封顶。
package agent

import (
	"context"
	"encoding/json"

	actool "github.com/Autumn-27/norma/tool"
)

// reconToolEnum 是 get_recon_results 的 tool_id 枚举说明（与 server 白名单一致）。
const reconToolEnum = "pentest.scan.dir-enum | pentest.scan.port-scan | pentest.scan.web-fingerprint | pentest.scan.subdomain-enum | pentest.scan.jsfinder | pentest.scan.param-discover | web.http_headers"

// getReconResults 注册只读查询工具；store 经 SetAssetStore 注入（t.as.Recon()）。
func (t *ToolSet) getReconResults() actool.CoreTool {
	return readTool(
		"get_recon_results",
		"查询侦察工作台沉淀的历史情报（recon_records：手动/AI 跑过的目录枚举、端口扫描、Web 指纹、子域名枚举、JS 接口提取、HTTP 响应头的归一化结果）。\n"+
			"系统提示词里的 <recon-context> 只是摘要；需要完整明细、其他目标或历史记录时用本工具。\n"+
			"参数可组合：target（精确匹配归一化目标）、tool_id（限定单一工具）、limit（默认 20，上限 100）。不带参数返回最近的记录。\n"+
			"返回：{records:[{job_id,tool_id,target,root_domain,summary,params,job_created_at}],count}",
		obj(map[string]any{
			"target":  str("按归一化目标精确过滤（如 http://example.com、192.168.1.10、example.com）"),
			"tool_id": str("按工具过滤，枚举：" + reconToolEnum),
			"limit":   intp("返回上限，默认 20，最大 100"),
		}),
		func(_ context.Context, in json.RawMessage) (actool.Result, error) {
			if t.as == nil {
				return actool.Errorf("get_recon_results 未启用: AssetStore 未初始化"), nil
			}
			var a struct {
				Target string `json:"target"`
				ToolID string `json:"tool_id"`
				Limit  int    `json:"limit"`
			}
			_ = json.Unmarshal(in, &a)
			if a.Limit <= 0 {
				a.Limit = 20
			}
			if a.Limit > 100 {
				a.Limit = 100
			}
			records, err := t.as.Recon().List(a.Target, a.ToolID, a.Limit)
			if err != nil {
				return actool.Errorf("查询失败: " + err.Error()), nil
			}
			// 投影：不返回 stdout_tail(原始响应头含 Cookie 等凭据,红线)、id/ingested_at(无模型价值)。
			type reconRow struct {
				JobID        string         `json:"job_id"`
				ToolID       string         `json:"tool_id"`
				Target       string         `json:"target"`
				RootDomain   string         `json:"root_domain,omitempty"`
				Params       map[string]any `json:"params,omitempty"`
				Summary      map[string]any `json:"summary"`
				JobCreatedAt string         `json:"job_created_at"`
			}
			rows := make([]reconRow, 0, len(records))
			for _, r := range records {
				rows = append(rows, reconRow{
					JobID: r.JobID, ToolID: r.ToolID, Target: r.Target, RootDomain: r.RootDomain,
					Params: r.Params, Summary: r.Summary, JobCreatedAt: r.JobCreatedAt,
				})
			}
			return jsonResult(map[string]any{
				"count":   len(rows),
				"records": rows,
			})
		},
	)
}
