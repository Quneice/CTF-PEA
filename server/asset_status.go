package server

import (
	"net/http"
	"strconv"

	"github.com/Quneice/CTF-PEA/db"
)

// getAssetStatus GET /api/assets/{id}/status.
func (s *Server) getAssetStatus(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	status, err := as.GetAssetStatus(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if status == nil {
		writeErr(w, http.StatusNotFound, "资产状态不存在")
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// putAssetStatus PUT/PATCH /api/assets/{id}/status — replace the current
// status snapshot and append one history event.
func (s *Server) putAssetStatus(w http.ResponseWriter, r *http.Request) {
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
		OnlineStatus        string         `json:"online_status"`
		ActivityLevel       string         `json:"activity_level"`
		ActivityScore       float64        `json:"activity_score"`
		ActivityWindowDays  int            `json:"activity_window_days"`
		CheckMethod         string         `json:"check_method"`
		ResponseTimeMS      int            `json:"response_time_ms"`
		ConsecutiveFailures int            `json:"consecutive_failures"`
		LastOnlineAt        string         `json:"last_online_at"`
		LastOfflineAt       string         `json:"last_offline_at"`
		LastCheckedAt       string         `json:"last_checked_at"`
		Detail              map[string]any `json:"detail"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
		return
	}
	if req.OnlineStatus == "" {
		req.OnlineStatus = "unknown"
	}
	assetRows, err := as.GetByIDs([]int64{id})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if len(assetRows) == 0 {
		writeErr(w, http.StatusNotFound, "资产不存在")
		return
	}
	if err := as.SetAssetStatus(db.AssetStatusInput{
		AssetID:             id,
		OnlineStatus:        req.OnlineStatus,
		ActivityLevel:       req.ActivityLevel,
		ActivityScore:       req.ActivityScore,
		ActivityWindowDays:  req.ActivityWindowDays,
		CheckMethod:         req.CheckMethod,
		ResponseTimeMS:      req.ResponseTimeMS,
		ConsecutiveFailures: req.ConsecutiveFailures,
		LastOnlineAt:        req.LastOnlineAt,
		LastOfflineAt:       req.LastOfflineAt,
		LastCheckedAt:       req.LastCheckedAt,
		Detail:              req.Detail,
		Source:              "api",
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	status, err := as.GetAssetStatus(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// listAssetStatusEvents GET /api/assets/{id}/status/events?limit=.
func (s *Server) listAssetStatusEvents(w http.ResponseWriter, r *http.Request) {
	as := s.assetStore()
	if as == nil {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	id, ok := assetPathID(w, r)
	if !ok {
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	events, err := as.ListAssetStatusEvents(id, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, events)
}
