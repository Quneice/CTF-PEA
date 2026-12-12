package server

import (
	"net/http"
	"strconv"

	"github.com/Quneice/CTF-PEA/db"
)

func assetOpsFilterFromRequest(r *http.Request) db.AssetOpsFilter {
	q := r.URL.Query()
	parse := func(key string) int64 {
		n, _ := strconv.ParseInt(q.Get(key), 10, 64)
		return n
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	return db.AssetOpsFilter{
		CompanyID: parse("company_id"),
		TaskID:    parse("task_id"),
		AssetID:   parse("asset_id"),
		Status:    q.Get("status"),
		Limit:     limit,
		Offset:    offset,
	}
}

func (s *Server) listAccessPaths(w http.ResponseWriter, r *http.Request) {
	s.listAssetOpsRows(w, r, "access_paths")
}

func (s *Server) listAssetCredentials(w http.ResponseWriter, r *http.Request) {
	s.listAssetOpsRows(w, r, "credentials")
}

func (s *Server) listAssetPrivileges(w http.ResponseWriter, r *http.Request) {
	s.listAssetOpsRows(w, r, "privileges")
}

func (s *Server) listAssetFootholds(w http.ResponseWriter, r *http.Request) {
	s.listAssetOpsRows(w, r, "footholds")
}

func (s *Server) listAttackSteps(w http.ResponseWriter, r *http.Request) {
	s.listAssetOpsRows(w, r, "attack_steps")
}

func (s *Server) listAssetOpsRows(w http.ResponseWriter, r *http.Request, kind string) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	rows, err := as.ListAssetOpsRows(kind, assetOpsFilterFromRequest(r))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) updateAccessPathStatus(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := pathInt(r, "id")
	if !ok || id <= 0 {
		writeErr(w, http.StatusBadRequest, "非法访问路径 id")
		return
	}
	var req struct {
		Status       string `json:"status"`
		Availability string `json:"availability"`
		Reason       string `json:"reason"`
		Source       string `json:"source"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := as.UpdateAssetAccessPathStatus(id, req.Status, req.Availability, req.Reason, req.Source); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

func (s *Server) recordCredentialUsage(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := pathInt(r, "id")
	if !ok || id <= 0 {
		writeErr(w, http.StatusBadRequest, "非法凭据 id")
		return
	}
	var req struct {
		AssetID        int64  `json:"asset_id"`
		ServiceAssetID int64  `json:"service_asset_id"`
		TaskID         int64  `json:"task_id"`
		CompanyID      int64  `json:"company_id"`
		UseMethod      string `json:"use_method"`
		Result         string `json:"result"`
		UsedAt         string `json:"used_at"`
		Notes          string `json:"notes"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if err := as.RecordAssetCredentialUsage(db.AssetCredentialUsageInput{
		CompanyID: req.CompanyID, TaskID: req.TaskID, CredentialID: id,
		AssetID: req.AssetID, ServiceAssetID: req.ServiceAssetID,
		UseMethod: req.UseMethod, Result: req.Result, UsedAt: req.UsedAt, Notes: req.Notes,
	}); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
