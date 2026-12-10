package db

import "testing"

func TestTaskCleanupApprovalOneShot(t *testing.T) {
	d := openNetworkTestDB(t)
	a, err := d.CreateTask("cleanup A", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	b, err := d.CreateTask("cleanup B", "goal", nil, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.SetTaskCleanupApproved(a.ID, true); err != nil {
		t.Fatal(err)
	}
	ok, err := d.ConsumeTaskCleanupApproved(a.ID)
	if err != nil || !ok {
		t.Fatalf("first consume = %v/%v", ok, err)
	}
	ok, err = d.ConsumeTaskCleanupApproved(a.ID)
	if err != nil || ok {
		t.Fatalf("second consume = %v/%v", ok, err)
	}
	// Another task is independent.
	ok, err = d.ConsumeTaskCleanupApproved(b.ID)
	if err != nil || ok {
		t.Fatalf("other task consume = %v/%v", ok, err)
	}
}
