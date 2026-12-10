package db

import "testing"

func TestConversationTaskBinding(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()

	task, err := d.CreateTask("对话任务绑定", "测试目标", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	taskID := task.ID

	c, err := d.CreateConversationForTask("recon", "绑定任务的对话", nil, &taskID)
	if err != nil {
		t.Fatal(err)
	}
	if c.TaskID == nil || *c.TaskID != taskID {
		t.Fatalf("created conversation task = %v, want %d", c.TaskID, taskID)
	}
	got, err := d.GetConversation(c.ID)
	if err != nil || got == nil || got.TaskID == nil || *got.TaskID != taskID {
		t.Fatalf("get conversation task = %+v err=%v", got, err)
	}
	list, err := d.ListConversations()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, it := range list {
		if it.ID == c.ID {
			found = true
			if it.TaskID == nil || *it.TaskID != taskID {
				t.Fatalf("list conversation task = %v", it.TaskID)
			}
		}
	}
	if !found {
		t.Fatal("created conversation missing from list")
	}

	// 解绑
	if err := d.UpdateConversationTask(c.ID, nil); err != nil {
		t.Fatal(err)
	}
	got, _ = d.GetConversation(c.ID)
	if got == nil || got.TaskID != nil {
		t.Fatalf("after clear task = %v, want nil", got.TaskID)
	}
	// 重新绑定
	if err := d.UpdateConversationTask(c.ID, &taskID); err != nil {
		t.Fatal(err)
	}
	// 任务删除 → FK SET NULL
	if err := d.DeleteTask(taskID); err != nil {
		t.Fatal(err)
	}
	got, _ = d.GetConversation(c.ID)
	if got == nil || got.TaskID != nil {
		t.Fatalf("after task delete task = %v, want nil", got.TaskID)
	}
}
