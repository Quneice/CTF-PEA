package db

import (
	"os"
	"testing"
)

// TestMain SQLite 版:每个测试用独立临时库(testDSN),不存在跨包共享库的
// 清理竞争,无需上游的 PostgreSQL advisory lock 串行化。
func TestMain(m *testing.M) {
	os.Exit(m.Run())
}
