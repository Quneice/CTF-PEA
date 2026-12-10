package server

import (
	"strings"

	actool "github.com/Autumn-27/norma/tool"
)

// mcpRawToolName strips the mcp__<server>__ prefix the MCP client uses for the
// agent-facing tool name. The UI, mcp_tools_cache and tool_filter all speak the
// server's raw tool names, so a filter stays readable and stable across servers.
func mcpRawToolName(server, full string) string {
	prefix := "mcp__" + server + "__"
	if strings.HasPrefix(full, prefix) {
		return strings.TrimPrefix(full, prefix)
	}
	return full
}

// filterMCPTools keeps only the tools listed in allow. Empty allow = all tools
// (legacy behavior). Both raw and full names are accepted so filters created
// against older prefixed caches keep working.
func filterMCPTools(server string, tools []actool.CoreTool, allow []string) []actool.CoreTool {
	if len(allow) == 0 {
		return tools
	}
	allowed := make(map[string]bool, len(allow))
	for _, name := range allow {
		name = strings.TrimSpace(name)
		if name != "" {
			allowed[name] = true
		}
	}
	if len(allowed) == 0 {
		return tools
	}
	out := make([]actool.CoreTool, 0, len(tools))
	for _, t := range tools {
		raw := mcpRawToolName(server, t.Name())
		if allowed[raw] || allowed[t.Name()] {
			out = append(out, t)
		}
	}
	return out
}
