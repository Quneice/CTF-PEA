package server

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/db"
)

func TestAssetAutoClassifyWritesSuggestions(t *testing.T) {
	s, d, _ := newPhaseSeedServer(t)
	as := d.Assets()

	assetID, err := as.UpsertRootDomain(db.UpsertRootDomainReq{Domain: "classify.example.test"})
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	t.Cleanup(func() { _, _ = as.DeleteByIDs([]int64{assetID}) })
	if err := as.EnsureDefaultAssetCategories(0); err != nil {
		t.Fatalf("seed categories: %v", err)
	}
	var oaID, vpnID int64
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='oa'`).Scan(&oaID); err != nil {
		t.Fatalf("load oa: %v", err)
	}
	if err := d.QueryRow(`SELECT id FROM asset_categories WHERE COALESCE(company_id,0)=0 AND code='vpn'`).Scan(&vpnID); err != nil {
		t.Fatalf("load vpn: %v", err)
	}
	// Existing human classification must survive the AI run.
	if err := as.SetAssetCategories(assetID, []int64{vpnID}); err != nil {
		t.Fatalf("set manual category: %v", err)
	}

	payload, _ := json.Marshal([]map[string]any{
		{"asset_id": assetID, "category_code": "oa", "confidence": 0.91, "reason": "登录页像 OA"},
	})
	prov := &scriptedLLMProvider{events: []llm.StreamEvent{{Type: llm.SETextDelta, Text: string(payload)}}}
	report, err := s.autoClassifyAssets(context.Background(), prov, []int64{assetID}, 10)
	if err != nil {
		t.Fatalf("auto classify: %v", err)
	}
	if report.Suggested != 1 || report.Requested != 1 {
		t.Fatalf("report = %+v", report)
	}

	var catID int64
	var confidence float64
	var status, source, reason string
	if err := d.QueryRow(`
SELECT category_id, confidence, status, source, reason
FROM asset_category_suggestions WHERE asset_id=?1`, assetID).
		Scan(&catID, &confidence, &status, &source, &reason); err != nil {
		t.Fatalf("load suggestion: %v", err)
	}
	if catID != oaID || confidence < 0.9 || status != "pending" || source != "ai" || reason == "" {
		t.Fatalf("suggestion = %d/%.2f/%q/%q/%q", catID, confidence, status, source, reason)
	}

	var manual int
	if err := d.QueryRow(`SELECT count(*) FROM asset_category_links WHERE asset_id=?1 AND category_id=?2`, assetID, vpnID).Scan(&manual); err != nil {
		t.Fatalf("manual link: %v", err)
	}
	if manual != 1 {
		t.Fatalf("manual category was overwritten")
	}
	var oaLinks int
	if err := d.QueryRow(`SELECT count(*) FROM asset_category_links WHERE asset_id=?1 AND category_id=?2`, assetID, oaID).Scan(&oaLinks); err != nil {
		t.Fatalf("oa link: %v", err)
	}
	if oaLinks != 0 {
		t.Fatalf("AI suggestion must not create a category link")
	}

	// Re-running dedups the pending suggestion.
	if _, err := s.autoClassifyAssets(context.Background(), prov, []int64{assetID}, 10); err != nil {
		t.Fatalf("second auto classify: %v", err)
	}
	var suggestions int
	if err := d.QueryRow(`SELECT count(*) FROM asset_category_suggestions WHERE asset_id=?1`, assetID).Scan(&suggestions); err != nil {
		t.Fatalf("count suggestions: %v", err)
	}
	if suggestions != 1 {
		t.Fatalf("suggestions = %d, want 1", suggestions)
	}
}
