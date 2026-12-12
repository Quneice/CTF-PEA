package server

import (
	"net/http"
	"strconv"

	"github.com/Quneice/CTF-PEA/db"
)

// listAssetCategories GET /api/asset-categories?company_id=.
func (s *Server) listAssetCategories(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	companyID, _ := strconv.ParseInt(r.URL.Query().Get("company_id"), 10, 64)
	categories, err := as.ListAssetCategories(companyID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, categories)
}

// createAssetCategory POST /api/asset-categories.
func (s *Server) createAssetCategory(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	var req struct {
		CompanyID    int64  `json:"company_id"`
		ParentID     int64  `json:"parent_id"`
		Code         string `json:"code"`
		Name         string `json:"name"`
		CategoryType string `json:"category_type"`
		Description  string `json:"description"`
		SortOrder    int    `json:"sort_order"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	id, err := as.CreateAssetCategory(db.AssetCategoryInput{
		CompanyID: req.CompanyID, ParentID: req.ParentID, Code: req.Code,
		Name: req.Name, CategoryType: req.CategoryType,
		Description: req.Description, SortOrder: req.SortOrder,
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": id})
}

// listAssetCategoriesForAsset GET /api/assets/{id}/categories.
func (s *Server) listAssetCategoriesForAsset(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	categories, err := as.ListAssetCategoriesForAsset(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, categories)
}

// setAssetCategoriesForAsset POST /api/assets/{id}/categories — replace links.
func (s *Server) setAssetCategoriesForAsset(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	var req struct {
		CategoryIDs []int64 `json:"category_ids"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := as.SetAssetCategories(id, req.CategoryIDs); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	categories, err := as.ListAssetCategoriesForAsset(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, categories)
}

// clearAssetCategoriesForAsset DELETE /api/assets/{id}/categories.
func (s *Server) clearAssetCategoriesForAsset(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	if err := as.SetAssetCategories(id, nil); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, []db.AssetCategory{})
}
