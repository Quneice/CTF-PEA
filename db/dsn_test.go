package db

import (
	"strings"
	"testing"
)

// 桌面版 DSN 契约:WAL/busy_timeout/foreign_keys/_txlock=immediate 四项兜底。
// immediate 是刻意的:读后写升级(snapshot conflict)在 WAL 下会立即返回
// SQLITE_BUSY 且 busy_timeout 不生效,并发写测试与真实双写都会踩中;
// 持锁从 BEGIN 开始的风险场景(evidence 恢复回调贯穿事务)已由
// WithInstalledSnapshots 降级为无事务顺序执行而结构性移除。
func TestEnsureDSNPragmasImmediate(t *testing.T) {
	got := ensureDSNPragmas("file:C:/data/ctf-pentest.db")
	for _, want := range []string{
		"_pragma=journal_mode(WAL)",
		"_pragma=busy_timeout(5000)",
		"_pragma=foreign_keys(ON)",
		"_txlock=immediate",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("缺少 %s: got %q", want, got)
		}
	}

	// 已带 _txlock 的调用方自定义 DSN:保持原样,不强改不重复。
	kept := ensureDSNPragmas("file:x.db?_txlock=deferred")
	if strings.Count(kept, "_txlock") != 1 || !strings.Contains(kept, "_txlock=deferred") {
		t.Errorf("已有 _txlock 应保持原样: got %q", kept)
	}
}
