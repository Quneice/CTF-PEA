package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/Autumn-27/norma/llm"
	"github.com/Quneice/CTF-PEA/agent"
	"github.com/Quneice/CTF-PEA/db"
)

// assetClassifySuggestion is one model-proposed category.
type assetClassifySuggestion struct {
	AssetID      int64   `json:"asset_id"`
	CategoryCode string  `json:"category_code"`
	Confidence   float64 `json:"confidence"`
	Reason       string  `json:"reason"`
}

type assetClassifyReport struct {
	Requested int      `json:"requested"`
	Suggested int      `json:"suggested"`
	Skipped   int      `json:"skipped"`
	Errors    []string `json:"errors,omitempty"`
}

// startAssetAutoClassify POST /api/assets/auto-classify — optional background
// classification. Suggestions land in asset_category_suggestions; manual links
// are never modified.
func (s *Server) startAssetAutoClassify(w http.ResponseWriter, r *http.Request) {
	prov, _, ok := s.globalProvider()
	if !ok || prov == nil {
		writeErr(w, http.StatusServiceUnavailable, "LLM 未就绪")
		return
	}
	var req struct {
		AssetIDs []int64 `json:"asset_ids"`
		Limit    int     `json:"limit"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		report, err := s.autoClassifyAssets(ctx, prov, req.AssetIDs, req.Limit)
		if err != nil {
			log.Printf("[asset-classify] failed: %v", err)
			return
		}
		log.Printf("[asset-classify] requested=%d suggested=%d skipped=%d errors=%d",
			report.Requested, report.Suggested, report.Skipped, len(report.Errors))
	}()
	writeJSON(w, http.StatusAccepted, map[string]any{"status": "accepted"})
}

// autoClassifyAssets is the synchronous core used by the handler and tests.
func (s *Server) autoClassifyAssets(ctx context.Context, prov llm.Provider, assetIDs []int64, limit int) (assetClassifyReport, error) {
	report := assetClassifyReport{}
	as := s.assetStore()
	if as == nil {
		return report, fmt.Errorf("database unavailable")
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	var assets []*db.Asset
	var err error
	if len(assetIDs) > 0 {
		if len(assetIDs) > limit {
			assetIDs = assetIDs[:limit]
		}
		assets, err = as.GetByIDs(assetIDs)
	} else {
		assets, err = as.UnclassifiedAssets(limit)
	}
	if err != nil {
		return report, err
	}
	report.Requested = len(assets)
	if len(assets) == 0 {
		return report, nil
	}
	categories, err := as.ListAssetCategories(0)
	if err != nil {
		return report, err
	}
	catByCode := map[string]int64{}
	for _, c := range categories {
		catByCode[strings.ToLower(c.Code)] = c.ID
	}
	if len(catByCode) == 0 {
		return report, fmt.Errorf("没有可用的资产分类")
	}

	type assetSummary struct {
		AssetID      int64    `json:"asset_id"`
		Type         string   `json:"type"`
		Domain       string   `json:"domain,omitempty"`
		URL          string   `json:"url,omitempty"`
		PageTitle    string   `json:"page_title,omitempty"`
		AppName      string   `json:"app_name,omitempty"`
		Technologies []string `json:"technologies,omitempty"`
		OS           *string  `json:"os,omitempty"`
		Banner       *string  `json:"banner,omitempty"`
	}
	summaries := make([]assetSummary, 0, len(assets))
	requested := map[int64]bool{}
	for _, a := range assets {
		requested[a.ID] = true
		summaries = append(summaries, assetSummary{
			AssetID: a.ID, Type: a.Type, Domain: a.Domain, URL: a.URL,
			PageTitle: a.PageTitle, AppName: a.AppName, Technologies: a.Technologies,
			OS: a.OS, Banner: a.Banner,
		})
	}
	catalog := make([]map[string]string, 0, len(categories))
	for _, c := range categories {
		catalog = append(catalog, map[string]string{"code": c.Code, "name": c.Name})
	}
	payload, _ := json.Marshal(map[string]any{"categories": catalog, "assets": summaries})
	text, err := streamCollectText(ctx, prov, agent.AssetClassifySystemPrompt, string(payload))
	if err != nil {
		return report, err
	}
	var suggestions []assetClassifySuggestion
	if err := json.Unmarshal([]byte(stripJSONFence(text)), &suggestions); err != nil {
		return report, fmt.Errorf("解析分类结果失败: %w", err)
	}
	for _, sug := range suggestions {
		if !requested[sug.AssetID] {
			report.Skipped++
			continue
		}
		catID, ok := catByCode[strings.ToLower(strings.TrimSpace(sug.CategoryCode))]
		if !ok || sug.Confidence < 0.5 {
			report.Skipped++
			continue
		}
		if _, err := as.AddAssetCategorySuggestion(db.AssetCategorySuggestion{
			AssetID: sug.AssetID, CategoryID: catID, Confidence: sug.Confidence,
			Reason: sug.Reason, Source: "ai", Status: "pending",
		}); err != nil {
			report.Errors = append(report.Errors, fmt.Sprintf("asset %d: %v", sug.AssetID, err))
			continue
		}
		report.Suggested++
	}
	return report, nil
}

func stripJSONFence(s string) string {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "```") {
		return s
	}
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[i+1:]
	}
	s = strings.TrimSpace(s)
	s = strings.TrimSuffix(s, "```")
	return strings.TrimSpace(s)
}
