package db

import (
	"fmt"
)

// AssetAttackStepInput is one entry in the engagement attack timeline.
type AssetAttackStepInput struct {
	CompanyID     int64
	TaskID        int64
	StepNo        int
	StepType      string
	Title         string
	Description   string
	SourceAssetID int64
	TargetAssetID int64
	FindingID     int64
	AccessPathID  int64
	CredentialID  int64
	PrivilegeID   int64
	FootholdID    int64
	OccurredAt    string
	Evidence      string
}

// RecordAssetAttackStep appends one timeline step.
func (s *AssetStore) RecordAssetAttackStep(in AssetAttackStepInput) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("asset store unavailable")
	}
	if in.TaskID <= 0 {
		return 0, fmt.Errorf("task id is required")
	}
	var id int64
	if err := s.db.QueryRow(`
INSERT INTO asset_attack_steps(company_id, task_id, step_no, step_type, title, description,
    source_asset_id, target_asset_id, finding_id, access_path_id, credential_id,
    privilege_id, foothold_id, occurred_at, evidence)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
    COALESCE(?14, CURRENT_TIMESTAMP), ?15)
RETURNING id`,
		nullableAssetID(in.CompanyID), in.TaskID, in.StepNo,
		defaultString(in.StepType, "other"), in.Title, in.Description,
		nullableAssetID(in.SourceAssetID), nullableAssetID(in.TargetAssetID),
		nullableAssetID(in.FindingID), nullableAssetID(in.AccessPathID),
		nullableAssetID(in.CredentialID), nullableAssetID(in.PrivilegeID),
		nullableAssetID(in.FootholdID), nilIfEmpty(in.OccurredAt),
		defaultString(in.Evidence, "{}"),
	).Scan(&id); err != nil {
		return 0, fmt.Errorf("insert attack step: %w", err)
	}
	return id, nil
}
