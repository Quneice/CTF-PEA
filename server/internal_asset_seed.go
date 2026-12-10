package server

import "log"

// ensureInternalAssetToolSchema adds the network_position field to the
// insert_assets schema stored in the tools table. SeedTool is first-insert-only
// and ToolResolve uses the DB schema, so without this patch existing installs'
// models never see the field even though the handler supports it.
func (s *Server) ensureInternalAssetToolSchema() {
	if s == nil || s.m == nil || s.m.pg == nil {
		return
	}
	const field = `{"type":"string","enum":["external","internal","unknown"],"description":"网络位置（可选）：内网目标填 internal，外网/边界填 external；省略时由 segment_id 的 layer、via_pivot_id 或私网 IP 自动推断"}`
	if _, err := s.m.pg.Exec(`
UPDATE tools SET schema = json_set(schema,
    '$.properties.assets.items.properties.network_position', json(?1))
WHERE key='insert_assets'
  AND json_valid(schema)
  AND json_type(schema, '$.properties.assets.items.properties') = 'object'
  AND json_type(schema, '$.properties.assets.items.properties.network_position') IS NULL`, field); err != nil {
		log.Printf("[internal-assets] insert_assets schema patch failed: %v", err)
	}
}

// seedInternalAssetToolBindings gives the standalone pentest/auto agents the
// internal asset model tools on existing databases. Fresh databases already get
// them from BuiltinToolSeeds; SeedTool is first-insert-only, so changed defaults
// need this one-time idempotent backfill.
func (s *Server) seedInternalAssetToolBindings() {
	if s == nil || s.m == nil || s.m.pg == nil {
		return
	}
	const flag = "internal_asset_tool_bindings_v1"
	if v, _, _ := s.m.pg.GetSetting(flag); v == "true" {
		return
	}
	if err := s.m.pg.AddAgentToToolBinding("pentest", []string{
		"register_network_segment", "register_pivot", "list_network_map",
	}); err != nil {
		log.Printf("[internal-assets] pentest 工具绑定失败(下次启动重试): %v", err)
		return
	}
	if err := s.m.pg.AddAgentToToolBinding("auto", []string{
		"register_network_segment", "list_network_map",
	}); err != nil {
		log.Printf("[internal-assets] auto 工具绑定失败(下次启动重试): %v", err)
		return
	}
	if err := s.m.pg.SetSetting(flag, "true"); err != nil {
		log.Printf("[internal-assets] 工具绑定标记失败: %v", err)
	}
}
