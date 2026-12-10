package db

import (
	"path/filepath"
	"testing"
)

func TestDebugTrig(t *testing.T) {
	dsn := "file:" + filepath.ToSlash(filepath.Join(t.TempDir(), "t.db")) +
		"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(10000)&_pragma=foreign_keys(ON)"
	d, err := Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err := d.Exec(`INSERT INTO explorations(goal) VALUES ('g')`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO tasks(description, goal, exploration_id) VALUES ('t','g',1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO assets(type, domain, task_ids) VALUES ('root_domain','trig.test','[1]')`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`UPDATE assets SET task_ids=json_merge_distinct(task_ids,'[1]') WHERE domain='trig.test'`); err != nil {
		t.Fatal(err)
	}
	var cnt int
	_ = d.QueryRow(`SELECT count(*) FROM task_asset_links`).Scan(&cnt)
	t.Logf("links after idempotent update: %d", cnt)
	// 直接重复插入(模拟 OR IGNORE 是否生效)
	if _, err := d.Exec(`INSERT OR IGNORE INTO task_asset_links(task_id, asset_id, source, source_summary) VALUES (1,1,'x','y')`); err != nil {
		t.Logf("dup insert err=%v", err)
	} else {
		t.Log("dup insert ignored ok")
	}
}
