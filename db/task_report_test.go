package db

import (
	"testing"
	"time"
)

func TestTaskReportUpsertAndGet(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	task, err := d.CreateTask("report task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}

	// 无记录 → (nil, nil)，不视为错误。
	rep, err := d.GetTaskReport(task.ID)
	if err != nil || rep != nil {
		t.Fatalf("empty GetTaskReport = (%+v, %v)", rep, err)
	}

	// generating 落库。
	if err := d.UpsertTaskReport(task.ID, "generating", "", "llm", ""); err != nil {
		t.Fatalf("upsert generating: %v", err)
	}
	rep, err = d.GetTaskReport(task.ID)
	if err != nil || rep == nil {
		t.Fatalf("GetTaskReport after generating = (%+v, %v)", rep, err)
	}
	if rep.Status != "generating" || rep.Content != "" || rep.Generator != "llm" {
		t.Fatalf("generating row = %+v", rep)
	}

	// done：内容与摘要来源更新，updated_at 前进（CURRENT_TIMESTAMP 秒级精度）。
	time.Sleep(1100 * time.Millisecond)
	if err := d.UpsertTaskReport(task.ID, "done", "# 渗透测试报告\n...", "llm", ""); err != nil {
		t.Fatalf("upsert done: %v", err)
	}
	rep, err = d.GetTaskReport(task.ID)
	if err != nil || rep == nil {
		t.Fatalf("GetTaskReport after done = (%+v, %v)", rep, err)
	}
	if rep.Status != "done" || rep.Content != "# 渗透测试报告\n..." {
		t.Fatalf("done row = %+v", rep)
	}
	if !rep.UpdatedAt.After(rep.CreatedAt) {
		t.Errorf("updated_at should advance: created=%v updated=%v", rep.CreatedAt, rep.UpdatedAt)
	}

	// failed：可带错误信息重写。
	if err := d.UpsertTaskReport(task.ID, "failed", "", "template", "llm timeout"); err != nil {
		t.Fatalf("upsert failed: %v", err)
	}
	rep, err = d.GetTaskReport(task.ID)
	if err != nil || rep == nil || rep.Status != "failed" || rep.Error != "llm timeout" {
		t.Fatalf("failed row = (%+v, %v)", rep, err)
	}
}

func TestTaskReportCascadeOnTaskDelete(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	task, err := d.CreateTask("cascade task", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.UpsertTaskReport(task.ID, "done", "content", "template", ""); err != nil {
		t.Fatal(err)
	}
	if err := d.DeleteTask(task.ID); err != nil {
		t.Fatalf("delete task: %v", err)
	}
	rep, err := d.GetTaskReport(task.ID)
	if err != nil || rep != nil {
		t.Fatalf("report should cascade-delete with task, got (%+v, %v)", rep, err)
	}
}
