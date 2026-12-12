package server

import (
	"strings"
	"testing"

	"github.com/Quneice/CTF-PEA/db"
)

func TestAttackTimelineSummary(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()
	task, err := d.CreateTask("timeline-report", "report fixture", nil, 0, 0)
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "timeline.example.test", TaskID: task.ID})
	if err != nil {
		t.Fatalf("upsert asset: %v", err)
	}
	t.Cleanup(func() {
		_ = d.DeleteTask(task.ID)
		_, _ = as.DeleteByIDs([]int64{assetID})
	})
	if _, err := as.UpsertAssetAccessPath(db.AssetAccessPathInput{
		TaskID: task.ID, Name: "timeline-vpn", PathType: "vpn", TargetAssetID: assetID,
		Status: "in_use", Availability: "available",
	}); err != nil {
		t.Fatalf("upsert path: %v", err)
	}
	if _, err := as.UpsertAssetPrivilege(db.AssetPrivilegeInput{
		TaskID: task.ID, AssetID: assetID, Account: "timelineuser",
		PrivilegeLevel: "root", Status: "active",
	}); err != nil {
		t.Fatalf("upsert privilege: %v", err)
	}
	if _, err := as.RecordAssetAttackStep(db.AssetAttackStepInput{
		TaskID: task.ID, StepType: "lateral_move", Title: "move to timeline host",
		Description: "via timeline-vpn", TargetAssetID: assetID,
	}); err != nil {
		t.Fatalf("record step: %v", err)
	}

	md, err := s.buildAttackTimelineMarkdown(task.ID)
	if err != nil {
		t.Fatalf("build timeline: %v", err)
	}
	for _, want := range []string{"## 攻击时间线", "move to timeline host", "timeline-vpn", "timelineuser"} {
		if !strings.Contains(md, want) {
			t.Fatalf("markdown missing %q:\n%s", want, md)
		}
	}

	empty, err := d.CreateTask("timeline-empty", "no steps", nil, 0, 0)
	if err != nil {
		t.Fatalf("create empty task: %v", err)
	}
	t.Cleanup(func() { _ = d.DeleteTask(empty.ID) })
	got, err := s.buildAttackTimelineMarkdown(empty.ID)
	if err != nil {
		t.Fatalf("empty timeline: %v", err)
	}
	if got != "" {
		t.Fatalf("empty timeline = %q", got)
	}
}
