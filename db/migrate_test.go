package db

import (
	"path/filepath"
	"testing"
)

// TestMigrateSQLite 验证:空目录 Open(应用 schema + 种子)→ 关键表存在 →
// 重复 Open 幂等(spec SQLite 化验收线的最小闭环)。
func TestMigrateSQLite(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "test.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer d.Close()

	for _, table := range []string{
		"companies", "assets", "company_scope", "explorations", "exploration_nodes",
		"exploration_edges", "activity", "main_sessions", "settings", "llm_profiles",
		"llm_profile_health", "task_categories", "tasks", "task_archives",
		"task_templates", "task_relations", "task_asset_links", "task_llm_profiles",
		"task_scope", "agents", "agent_prompts", "agent_prompt_vars", "mcp_servers",
		"mcp_tools_cache", "agent_visibility", "agent_skill_visibility",
		"skill_usage", "tool_usage", "tools", "conversations",
		"conversation_activities", "agent_triggers", "scheduler_state",
		"task_schedules", "task_schedule_tasks", "task_schedule_history",
		"intercept_rules", "intercept_pending", "findings", "finding_retests",
		"traffic_evidence_snapshots", "finding_traffic_bindings", "server_logs",
		"side_question_sessions", "side_question_requests", "asset_intercept_rules",
		"task_intercept_rules", "notification_channels", "notification_events",
		"notification_deliveries", "finding_cases", "finding_case_members",
		"finding_case_events", "finding_case_suggestions",
		"finding_case_suggestion_members", "finding_case_blocks",
		"finding_case_review_runs", "task_constraints", "task_intelligence",
		"api_tokens", "api_token_tasks", "mcp_audit_log",
	} {
		var name string
		if err := d.QueryRow(
			`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table,
		).Scan(&name); err != nil {
			t.Fatalf("表 %s 不存在: %v", table, err)
		}
	}

	// 内置 agent 种子已写入(复用上游 seedBuiltins 语义)
	var agents int
	if err := d.QueryRow(`SELECT count(*) FROM agents WHERE builtin`).Scan(&agents); err != nil {
		t.Fatal(err)
	}
	if agents != len(builtinAgents) {
		t.Fatalf("builtin agents = %d, want %d", agents, len(builtinAgents))
	}

	// 幂等:同一文件再 Open 一次
	d2, err := Open(dsn)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer d2.Close()
	if err := d2.QueryRow(`SELECT count(*) FROM agents WHERE builtin`).Scan(&agents); err != nil {
		t.Fatal(err)
	}
	if agents != len(builtinAgents) {
		t.Fatalf("reopen 后 builtin agents = %d, want %d(重复 seed)", agents, len(builtinAgents))
	}
}
